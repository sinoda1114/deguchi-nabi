// next build が Google Fonts を取りに行かないように、代わりの CSS を渡す。
// Next.js の NEXT_FONT_GOOGLE_MOCKED_RESPONSES がこのファイルを読む。
// layout.tsx のフォントの指定を変えたら、URL も合わせる(合わないと build が「url not found」で止まる)。
const css = (family) =>
  `@font-face { font-family: '${family}'; font-style: normal; font-weight: 400; src: local('${family}'); }`;

module.exports = {
  "https://fonts.googleapis.com/css2?family=Geist+Mono:wght@100..900&display=swap":
    css("Geist Mono"),
  "https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700;900&display=swap":
    css("Noto Sans JP"),
};
