"""Home Assistant and LAN test runner. Requires gack951/kirigamine's smart module."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import time
from xml.etree import ElementTree

from websockets.sync.client import connect

import smart


class HomeAssistant:
    def __init__(self, socket, token, entity):
        self.socket = socket
        self.seq = 0
        self.entity = entity
        if self.receive()["type"] != "auth_required":
            raise ValueError("Unexpected HA greeting")
        socket.send(json.dumps({"type": "auth", "access_token": token}))
        if self.receive()["type"] != "auth_ok":
            raise ValueError("Home Assistant authentication failed")
        entry, = [e for e in self.call("config/entity_registry/list")
                  if e["entity_id"] == entity and e["platform"] == "echonet_lite" and not e["disabled_by"]]
        device, = [d for d in self.call("config/device_registry/list") if d["id"] == entry["device_id"]]
        identifier, = [v.split("-")[0] for k, v in device["identifiers"]
                       if k == "echonet_lite" and v.endswith("-013001")]
        self.identifier = bytes.fromhex(identifier)
        if len(self.identifier) != 17 or self.identifier[:4] != bytes.fromhex("fe000006"):
            raise ValueError("Unrecognized Mitsubishi ECHONET device identifier")

    def receive(self):
        return json.loads(self.socket.recv(timeout=8))

    def call(self, action, **data):
        self.seq += 1
        self.socket.send(json.dumps(dict(id=self.seq, type=action, **data)))
        reply = self.receive()
        if reply.get("id") != self.seq or not reply.get("success"):
            raise RuntimeError("Home Assistant failed " + action)
        return reply["result"]

    def state(self):
        target, = [s for s in self.call("get_states") if s["entity_id"] == self.entity]
        return target["state"]

    def set_fan(self, enabled):
        self.call("call_service", domain="climate", service="set_hvac_mode",
                  target={"entity_id": self.entity},
                  service_data={"hvac_mode": "fan_only" if enabled else "off"})


class Unit:
    def __init__(self, host, identifier):
        ip = ipaddress.IPv4Address(host)
        if not any(ip in ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            raise ValueError("Use a LAN address")
        self.host = str(ip)
        self.identifier = identifier
        self.mac = (identifier[6:9] + identifier[11:14]).hex()

    def codec(self, **args):
        # Retry an occasional timeout only for idempotent reads.
        try:
            reply = smart.exchange(self.host, "<CSV></CSV>")
        except OSError:
            time.sleep(1)
            reply = smart.exchange(self.host, "<CSV></CSV>")
        data = dict(xml=ElementTree.tostring(reply, encoding="unicode"), mac=self.mac, **args)
        result = subprocess.run(["node", str(Path(__file__).with_name("lan-vanes.js"))],
                                input=json.dumps(data), capture_output=True, text=True,
                                env={"PATH": os.environ["PATH"]}, timeout=5)
        if result.returncode:
            raise RuntimeError("LAN identity, settings or command failed validation")
        return json.loads(result.stdout)

    def read(self):
        return self.codec()["state"]

    def send(self, left, right, *, restoring=False):
        prepared = self.codec(positions={"left": left, "right": right})
        if not restoring and not fan_running(prepared["state"]):
            raise RuntimeError("Fan-only operation required")
        smart.exchange(self.host, prepared["request"])


def fan_running(s):
    return s["power"] and s["mode"] == 7 and s["airflow"] == 0


def pair(s):
    return s["left"], s["right"]


def observe(unit, condition, seconds=22):
    deadline = time.monotonic() + seconds
    while True:
        time.sleep(1.2)
        try:
            current = unit.read()
        except OSError:
            if time.monotonic() < deadline:
                continue
            raise
        if condition(current) or time.monotonic() >= deadline:
            return current


def set_pair(ha, unit, target, active, hold=3):
    if not fan_running(active) or ha.state() != "fan_only":
        raise RuntimeError("Fan-only operation required")
    print("Request (left, right)", target, flush=True)
    sent_at = time.monotonic()
    unit.send(*target)
    first = observe(unit, lambda s: pair(s) == target or not fan_running(s))
    print("First readback", pair(first), "after", round(time.monotonic() - sent_at, 1), "s", flush=True)
    if not fan_running(first):
        raise RuntimeError("Operating mode changed")
    time.sleep(hold)
    second = unit.read()
    print("Second readback", pair(second), "HA", ha.state(), flush=True)
    for current in (first, second):
        if any(current[k] != active[k] for k in active if k not in ("left", "right")):
            raise RuntimeError("Unexpected non-vane state change")
        if pair(current) != target:
            raise RuntimeError("Independent control not confirmed")


def trial(ha, unit, allow_fan=False, hold=3, resume_fan=False):
    original = unit.read()
    starting = ha.state()
    print("Before", starting, original, flush=True)
    stopped = starting == "off" and not original["power"]
    if stopped and (not allow_fan or original["mode"] != 7):
        raise ValueError("Trial needs fan-only mode or a stopped unit already set to fan-only with --allow-fan")
    if not stopped and not (starting == "fan_only" and fan_running(original)):
        raise ValueError("Unexpected operation, no change made")
    if original["airflow"] != 0:
        raise ValueError("Sensor-directed airflow active")
    status = smart.read_status(unit.host, unit.identifier)
    if status.special or status.standby:
        raise ValueError("Not idle or in ordinary operation")
    if status.drying and not (stopped and allow_fan and resume_fan):
        raise ValueError("Post-operation flag set")
    touched = False
    restore_error = False
    try:
        if stopped:
            ha.set_fan(True)
        active = observe(unit, fan_running)
        if not fan_running(active) or pair(active) != pair(original):
            raise RuntimeError("Unable to confirm stable fan-only state")
        if ha.state() != "fan_only":
            raise RuntimeError("HA has not confirmed fan-only mode")
        for target in [(5, 1), (2, 1), (1, 5)]:
            touched = True
            set_pair(ha, unit, target, active, hold)
        print("All independent readbacks matched", flush=True)
    finally:
        try:
            if touched:
                print("Restoring (left, right)", pair(original), flush=True)
                unit.send(*pair(original), restoring=True)
                restored = observe(unit, lambda s: pair(s) == pair(original))
                restore_error = pair(restored) != pair(original)
        finally:
            if stopped:
                ha.set_fan(False)
            final = observe(unit, lambda s: s == original)
            final_mode = ha.state()
            print("After", final_mode, final, flush=True)
            if restore_error or final != original or final_mode != starting:
                raise RuntimeError("Restoration needs verification")


def run(url, token, entity, host, *, test=False, allow_fan=False, resume_fan=False, positions=None):
    endpoint = url.rstrip("/").replace("https://", "wss://").replace("http://", "ws://")
    with connect(endpoint + "/api/websocket", open_timeout=6, close_timeout=2, max_size=16*1024*1024) as ws:
        ha = HomeAssistant(ws, token, entity)
        unit = Unit(host, ha.identifier)
        if test:
            trial(ha, unit, allow_fan, resume_fan=resume_fan)
        elif positions is not None:
            set_pair(ha, unit, tuple(positions), unit.read())
        else:
            print(ha.state(), unit.read())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("entity")
    parser.add_argument("host")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--test", action="store_true", help="try three pairs and restore the previous settings")
    modes.add_argument("--set", nargs=2, type=int, choices=[0,1,2,3,4,5,7], metavar=("LEFT", "RIGHT"),
                       help="keep these positions, requires an already running fan-only unit")
    parser.add_argument("--allow-fan", action="store_true", help="allow a short fan-only run for --test")
    parser.add_argument("--resume-fan", action="store_true", help="allow --test --allow-fan during post-run drying")
    opts = parser.parse_args()
    run(os.environ["HA_URL"], os.environ["HA_TOKEN"], opts.entity, opts.host,
        test=opts.test, allow_fan=opts.allow_fan, resume_fan=opts.resume_fan, positions=opts.set)
