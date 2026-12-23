# 霧ヶ峰の熱画像と左右独立の上下風向を調べた結果

**追記**　以下は旧クラウド向けのオフライン調査時点の記録。別途、[Home Assistant と宅内通信を使う試験](ha-vanes.ja.md)で左右別の設定と本体からの読み戻しを確認した。旧クラウドと MyMU の API は引き続き実機未検証。

対象は [ikuwow 版 2.1.0](https://github.com/ikuwow/homebridge-mitsubishi-aircon/tree/ac3545141513a4678d2d400a2d9ca0b3214d8a36)。このブランチは調査用で、プラグインの通常動作は変更していない。三菱のサービスへのログイン、実機の操作、実データの収集は行っていない。

| 目的 | 確認したこと | 未確認の点 |
|---|---|---|
| 熱画像を取得する | 三菱は画像を取得し、アプリで表示する。機器の対応フラグと有効状態には公開実装がある | 画像を返す Web API の呼び出し方、権限、応答形式、画素ごとの温度が得られるか |
| 左右の上下風向を別々に設定する | 国内機で独立制御の報告がある。プラグインの既存形式を基に左右の値を別のフレームに格納できた | 旧サービスがこの組み合わせを受理・転送するか、現行 MyMU が同じ形式を使うか、各機種が実行するか |

## どの通信を調べたか

- [三菱の構成図](https://www.giho.mitsubishielectric.co.jp/giho/pdf/2021/2109103.pdf#page=2)には、MyMU の共通 API と他社向けの外部連携 API が描かれている。今回の 2 機能について、個人が使える MyMU の API 仕様は確認できなかった。
- [通信処理](../lib/service.js)は旧「霧ヶ峰REMOTE」の RacEstVis に XML を送る。[作者の報告](https://github.com/ikuwow/homebridge-mitsubishi-aircon/blob/ac3545141513a4678d2d400a2d9ca0b3214d8a36/README.md#notes)は、MyMU 移行後も作者のアカウントで旧サービスから応答があったというもの。別のアカウントや MyMU 固有機能については未確認。
- 以下のバイト位置は先頭の 5 バイトを除いたペイロードを 0 から数えた値。室内機の通信端子 CN105 向けの公開実装と旧 XML 内のフレームの構造を照合した。CN105 の実機報告だけでは Web API の挙動は決まらない。

## 熱画像

[MyMU のプライバシーポリシー第 2 項](https://www.mitsubishielectric.co.jp/home/mymu/privacy.html)は三菱が取得する情報に熱画像を含めている。[旧アプリの規約 p.3](https://www.mitsubishielectric.co.jp/home/kirigamine/function/remote/pdf/terms_202205.pdf#page=3)も、機能の有効化後に三菱が赤外線センサーから画像を取得すると説明している。

| 情報 | 公開実装が示す場所 | 意味 |
|---|---|---|
| 機種の対応 | [0x7B / 0xC9 のバイト 6](https://github.com/muart-group/muart-group.github.io/blob/87f8d9f4110968efaa5a80a57030599d0bb45980/docs/developer/it-protocol/0x7B-identify-response/0xC9-base-capabilities.md) | 0x08 が熱画像、0x40 がタッチ気流 |
| 有効状態の読み取り | [0x62 / 0x09 のバイト 7](https://github.com/jdz99999/MitsubishiCN105ESPHome/blob/ed1ba8682e43e9c7e29db4cb9cfc99534f29ed35/components/cn105/hp_readings.cpp#L148-L153) | 熱画像のオン・オフ |
| 有効状態の変更 | [0x41 / 0x08 のバイト 1 と 9](https://github.com/jdz99999/MitsubishiCN105ESPHome/blob/ed1ba8682e43e9c7e29db4cb9cfc99534f29ed35/components/cn105/cn105_protocol.h#L327-L333) | バイト 1 の 0x80 で変更を指定、バイト 9 に設定値 |
| 画像や温度分布 | [同実装の説明](https://github.com/jdz99999/MitsubishiCN105ESPHome/blob/ed1ba8682e43e9c7e29db4cb9cfc99534f29ed35/README.md#L1000) | 画像本体はこの実装では扱えない |

[旧プラグインの解析処理](../lib/parse.js)は 0x09 応答のバイト 5 の 0x04 を `isWatch` として保存する。バイト 7 の熱画像有効状態とは別の値で、画像取得処理もない。

[状態要求のテンプレート](../lib/request_status.xml)は 0x02、0x03、0x03 の順。3 件目は 0x03 に対するチェックサムが一致せず、0x09 に対する値と一致した。意図やサービス側の処理は不明なので元の要求は変更していない。仮に 0x09 を読めても、上記の有効状態だけから画像は生成できない。

## 左右独立の上下風向

[三菱の機種別条件](https://www.mitsubishielectric.co.jp/home/kirigamine/function/mymu/)では、Z シリーズの手動風向調節は 2024 年度以降。対応機の[上下風向設定](https://www.mitsubishielectric.co.jp/home/kirigamine/shared/pdf/remote_mymu.pdf#page=32)と[熱画像上で送風先を選ぶタッチ気流](https://www.mitsubishielectric.co.jp/home/kirigamine/shared/pdf/remote_mymu.pdf#page=49)は別操作。

[国内の MSZ-R2225、MSZ-ZW2525、MSZ-ZW9025S の報告](https://github.com/MitsubishiCN105ESPHome/MitsubishiCN105ESPHome/pull/794#issuecomment-7360299345)によると、アプリでは次の 3 フレームを順に使う。右への指示で両方が動く機種があり、最後に左の位置を指定する順番に意味がある。[0x33 に応答しない個体の報告](https://github.com/MitsubishiCN105ESPHome/MitsubishiCN105ESPHome/pull/794#issuecomment-7349911301)もある。

| 順序 | コマンド | 設定内容 |
|---|---|---|
| 1 | 0x41 / 0x08 | 運転に関する付加設定。試作では旧プラグインの出力を維持 |
| 2 | 0x41 / 0x01 | [バイト 1 の 0x10 とバイト 7](https://github.com/jdz99999/MitsubishiCN105ESPHome/blob/ed1ba8682e43e9c7e29db4cb9cfc99534f29ed35/components/cn105/cn105_protocol.h#L84-L94)で右側を指定 |
| 3 | 0x41 / 0x33 | [バイト 1 の 0x02 とバイト 4](https://github.com/jdz99999/MitsubishiCN105ESPHome/blob/ed1ba8682e43e9c7e29db4cb9cfc99534f29ed35/components/cn105/cn105_protocol.h#L336-L365)で左側を指定 |

[元の送信テンプレート](../lib/request_set.xml)は 2 フレーム固定で、風向変更の指定も 0x33 もない。試作では 3 つの VALUE を含む CODE 要素だけを生成する。0x01 のバイト 15 は送信元を示すとされ、元の 0x42 を維持した。0x33 はクラウド用の実例を確認できず、指定箇所以外のペイロードをゼロと仮定した。

読み取りでは [0x62 / 0x02 のバイト 15](https://github.com/muart-group/muart-group.github.io/blob/87f8d9f4110968efaa5a80a57030599d0bb45980/docs/developer/it-protocol/0x62-get-response/0x02-get-settings.md)が左側の候補。国内機の報告者も右側と異なる状態での追従は未確認としている。右側だけ、左側だけを順に変えた前後の応答を比較し、バイト 7 と 15 が独立に追従するかの検証が必要。

## オフラインでの再現

Node.js 22 で検証。依存関係のインストール後はネット接続も認証情報も不要。

```sh
npm install --ignore-scripts --no-save
npm test
node --test test/mymu-capabilities.js
node tools/preview-vanes.js 1 5
```

- [テスト](../test/mymu-capabilities.js)は HTTP 通信を模擬し、既存の状態要求と 5 運転モードの設定要求を検査する。合成した応答で温度とフラグの扱いを比較し、試作では左右各 7 値の全 49 組について格納位置、順序、長さ、チェックサムを検証する。
- [XML の試作](../tools/preview-vanes.js)の引数は左、右の順。0 は自動、1〜5 は固定、7 はスイング。**出力は送信しないこと。** 既存の設定処理を比較に使うため、架空の電源・冷房・設定温度なども含む。
- [応答の確認](../tools/inspect-legacy-status.js)は、手元にある旧サービスの状態応答を `node tools/inspect-legacy-status.js < status.xml` で読む。期待する形式は `LSV/CODE/VALUE`。風向候補、対応フラグ、熱画像有効状態、対象外の件数だけを出力する。空配列は対象のフレームがないことを示し、機器の非対応は意味しない。実データや認証情報をリポジトリに置かないこと。
