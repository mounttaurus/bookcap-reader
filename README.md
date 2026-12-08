# Book-Capture リーダー

ブック体裁の PDF（1ページ＝1画面の本）を、Kindle のように **1枚ずつめくって** 読むための Webページです。
インストールも拡張機能も要りません。PC・タブレット・スマホのブラウザで開けます。

**開く：** https://mounttaurus.github.io/bookcap-reader/

## できること
- 1画面に1枚を表示し、キー・画面の左右を押す・スワイプ・ホイール（1ノッチ1ページ）でめくる
- めくる向きの切り替え（縦書きの本は「←で進む」）。PDF に右綴じ（`/ViewerPreferences/Direction /R2L`）と書いてあれば自動
- 拡大（Ctrl+ホイール・ピンチ・ダブルクリック）、白黒反転、しおり、続きから開く
- 文字の入った PDF なら、本の中を検索して一致した箇所を黄色く囲む
- 開いた PDF を端末の中（ブラウザの IndexedDB）にしまい、次からは本棚から開く

## データについて
- PDF は **その端末のブラウザの中だけ** で開きます。どこにも送りません（このページは外部と通信しません）。
- PDF の表示には Mozilla の [pdf.js](https://github.com/mozilla/pdf.js)（Apache-2.0、`vendor/pdfjs/`）を同梱しています。

このリポジトリは公開用の写しです。元のソースは非公開リポジトリの `webreader/` にあり、そこから `publish-webreader.ps1` で反映しています。
