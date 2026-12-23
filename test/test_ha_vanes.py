"""Offline tests for HA trial sequencing. No HA server or smart client needed."""
import contextlib
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
with patch.dict(sys.modules, {"smart": Mock(), "websockets.sync.client": Mock()}):
    import ha_vanes as runner


class Fixture:
    def __init__(self):
        self.host = "192.0.2.1"
        self.identifier = b"fixture"
        self.values = dict(left=0, right=0, power=False, mode=7, airflow=0)
        self.events = []

    def state(self):
        return "fan_only" if self.values["power"] else "off"

    def set_fan(self, enabled):
        self.events.append(("power", enabled))
        self.values["power"] = enabled

    def read(self):
        return dict(self.values)

    def send(self, left, right, *, restoring=False):
        self.events.append(("vanes", left, right))
        self.values.update(left=left, right=right)


class Trial(unittest.TestCase):
    def setUp(self):
        self.unit = Fixture()
        self.initial = self.unit.read()
        self.enterContext(patch.object(runner.time, "sleep"))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.status = self.enterContext(patch.object(runner.smart, "read_status"))
        self.status.return_value = Mock(special=False, drying=False, standby=False)

    def run_trial(self):
        runner.trial(self.unit, self.unit, allow_fan=True)

    def test_round_trip(self):
        self.run_trial()
        self.assertEqual(self.unit.events, [
            ("power", True), ("vanes", 5, 1), ("vanes", 2, 1),
            ("vanes", 1, 5), ("vanes", 0, 0), ("power", False)])
        self.assertEqual(self.unit.read(), self.initial)

    def test_no_unexpected_start(self):
        with self.assertRaises(ValueError):
            runner.trial(self.unit, self.unit)
        self.status.return_value.drying = True
        with self.assertRaises(ValueError):
            self.run_trial()
        self.assertEqual(self.unit.events, [])

    def test_explicit_setting_has_no_power_control(self):
        with self.assertRaises(RuntimeError):
            runner.set_pair(self.unit, self.unit, (2, 5), self.unit.read())
        self.unit.values.update(power=True)
        runner.set_pair(self.unit, self.unit, (2, 5), self.unit.read())
        self.assertEqual(self.unit.events, [("vanes", 2, 5)])

    def test_no_echo_is_reported_and_restored(self):
        send = self.unit.send
        self.unit.send = lambda left, right, **kw: send(right, right, **kw)
        with patch.object(runner.time, "monotonic", side_effect=range(0, 10000, 30)):
            with self.assertRaisesRegex(RuntimeError, "Independent"):
                self.run_trial()
        self.assertEqual(self.unit.read(), self.initial)

    def test_preserve_running_unit(self):
        self.unit.values.update(power=True, left=2, right=3)
        original = self.unit.read()
        self.run_trial()
        self.assertEqual(self.unit.read(), original)
        self.assertFalse(any(e[0] == "power" for e in self.unit.events))

    def test_ambiguous_write_restores_first(self):
        send = self.unit.send

        def dropped_reply(*args, **kwargs):
            send(*args, **kwargs)
            if not kwargs.get("restoring"):
                raise TimeoutError("simulated lost reply")

        self.unit.send = dropped_reply
        with self.assertRaises(TimeoutError):
            self.run_trial()
        self.assertEqual(self.unit.read(), self.initial)
        self.assertEqual(self.unit.events[-2:], [("vanes", 0, 0), ("power", False)])

    def test_restore_error_does_not_leave_fan_running(self):
        send = self.unit.send

        def restore_error(*args, **kwargs):
            if kwargs.get("restoring"):
                raise OSError("lost LAN connection")
            send(*args, **kwargs)

        self.unit.send = restore_error
        with patch.object(runner.time, "monotonic", side_effect=range(0, 10000, 30)):
            with self.assertRaisesRegex(RuntimeError, "Restoration"):
                self.run_trial()
        self.assertEqual(self.unit.events[-1], ("power", False))


if __name__ == "__main__":
    unittest.main()
