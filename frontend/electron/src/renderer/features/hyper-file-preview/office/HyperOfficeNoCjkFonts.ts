// Stands in for the optional @betteroffice/fonts-cjk add-on (35 MB of Chinese, Japanese and Korean faces), which the
// app does not ship. The font package then treats CJK faces as unavailable: it throws for them as it does when the
// add-on is not installed, and the engines fall back as described in HyperOfficeFonts.ts.
export const CJK_FONT_ASSET_URLS = undefined;
