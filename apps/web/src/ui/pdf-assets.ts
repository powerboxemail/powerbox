/**
 * Files pdf.js asks for by name while it draws: the fonts every PDF reader is
 * expected to have, character maps for Chinese, Japanese and Korean text, and
 * decoders for scanned pages. Each is fetched only when a PDF needs it. They
 * are imported one by one so the build finds them wherever npm put them, and
 * never inlined, since the page's CSP doesn't allow fetching data: addresses.
 */
import a0 from 'pdfjs-dist/cmaps/UniCNS-UCS2-H.bcmap?url&no-inline'
import a1 from 'pdfjs-dist/cmaps/UniCNS-UCS2-V.bcmap?url&no-inline'
import a2 from 'pdfjs-dist/cmaps/UniCNS-UTF16-H.bcmap?url&no-inline'
import a3 from 'pdfjs-dist/cmaps/UniCNS-UTF16-V.bcmap?url&no-inline'
import a4 from 'pdfjs-dist/cmaps/UniGB-UCS2-H.bcmap?url&no-inline'
import a5 from 'pdfjs-dist/cmaps/UniGB-UCS2-V.bcmap?url&no-inline'
import a6 from 'pdfjs-dist/cmaps/UniGB-UTF16-H.bcmap?url&no-inline'
import a7 from 'pdfjs-dist/cmaps/UniGB-UTF16-V.bcmap?url&no-inline'
import a8 from 'pdfjs-dist/cmaps/UniJIS-UCS2-H.bcmap?url&no-inline'
import a9 from 'pdfjs-dist/cmaps/UniJIS-UCS2-V.bcmap?url&no-inline'
import a10 from 'pdfjs-dist/cmaps/UniJIS-UTF16-H.bcmap?url&no-inline'
import a11 from 'pdfjs-dist/cmaps/UniJIS-UTF16-V.bcmap?url&no-inline'
import a12 from 'pdfjs-dist/cmaps/UniKS-UCS2-H.bcmap?url&no-inline'
import a13 from 'pdfjs-dist/cmaps/UniKS-UCS2-V.bcmap?url&no-inline'
import a14 from 'pdfjs-dist/cmaps/UniKS-UTF16-H.bcmap?url&no-inline'
import a15 from 'pdfjs-dist/cmaps/UniKS-UTF16-V.bcmap?url&no-inline'
import a16 from 'pdfjs-dist/cmaps/GB-EUC-H.bcmap?url&no-inline'
import a17 from 'pdfjs-dist/cmaps/GB-EUC-V.bcmap?url&no-inline'
import a18 from 'pdfjs-dist/cmaps/GBK-EUC-H.bcmap?url&no-inline'
import a19 from 'pdfjs-dist/cmaps/GBK-EUC-V.bcmap?url&no-inline'
import a20 from 'pdfjs-dist/cmaps/GBKp-EUC-H.bcmap?url&no-inline'
import a21 from 'pdfjs-dist/cmaps/GBKp-EUC-V.bcmap?url&no-inline'
import a22 from 'pdfjs-dist/cmaps/GBK2K-H.bcmap?url&no-inline'
import a23 from 'pdfjs-dist/cmaps/GBK2K-V.bcmap?url&no-inline'
import a24 from 'pdfjs-dist/cmaps/B5pc-H.bcmap?url&no-inline'
import a25 from 'pdfjs-dist/cmaps/B5pc-V.bcmap?url&no-inline'
import a26 from 'pdfjs-dist/cmaps/ETen-B5-H.bcmap?url&no-inline'
import a27 from 'pdfjs-dist/cmaps/ETen-B5-V.bcmap?url&no-inline'
import a28 from 'pdfjs-dist/cmaps/90ms-RKSJ-H.bcmap?url&no-inline'
import a29 from 'pdfjs-dist/cmaps/90ms-RKSJ-V.bcmap?url&no-inline'
import a30 from 'pdfjs-dist/cmaps/90msp-RKSJ-H.bcmap?url&no-inline'
import a31 from 'pdfjs-dist/cmaps/90msp-RKSJ-V.bcmap?url&no-inline'
import a32 from 'pdfjs-dist/cmaps/EUC-H.bcmap?url&no-inline'
import a33 from 'pdfjs-dist/cmaps/EUC-V.bcmap?url&no-inline'
import a34 from 'pdfjs-dist/cmaps/KSC-EUC-H.bcmap?url&no-inline'
import a35 from 'pdfjs-dist/cmaps/KSC-EUC-V.bcmap?url&no-inline'
import a36 from 'pdfjs-dist/cmaps/KSCms-UHC-H.bcmap?url&no-inline'
import a37 from 'pdfjs-dist/cmaps/KSCms-UHC-V.bcmap?url&no-inline'
import a38 from 'pdfjs-dist/cmaps/H.bcmap?url&no-inline'
import a39 from 'pdfjs-dist/cmaps/V.bcmap?url&no-inline'
import a40 from 'pdfjs-dist/cmaps/UniJIS-UCS2-HW-H.bcmap?url&no-inline'
import a41 from 'pdfjs-dist/cmaps/UniJIS-UCS2-HW-V.bcmap?url&no-inline'
import a42 from 'pdfjs-dist/cmaps/KSCms-UHC-HW-H.bcmap?url&no-inline'
import a43 from 'pdfjs-dist/cmaps/KSCms-UHC-HW-V.bcmap?url&no-inline'
import a44 from 'pdfjs-dist/cmaps/Adobe-CNS1-UCS2.bcmap?url&no-inline'
import a45 from 'pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap?url&no-inline'
import a46 from 'pdfjs-dist/cmaps/Adobe-Japan1-UCS2.bcmap?url&no-inline'
import a47 from 'pdfjs-dist/cmaps/Adobe-Korea1-UCS2.bcmap?url&no-inline'
import a48 from 'pdfjs-dist/standard_fonts/FoxitDingbats.pfb?url&no-inline'
import a49 from 'pdfjs-dist/standard_fonts/FoxitFixed.pfb?url&no-inline'
import a50 from 'pdfjs-dist/standard_fonts/FoxitFixedBold.pfb?url&no-inline'
import a51 from 'pdfjs-dist/standard_fonts/FoxitFixedBoldItalic.pfb?url&no-inline'
import a52 from 'pdfjs-dist/standard_fonts/FoxitFixedItalic.pfb?url&no-inline'
import a53 from 'pdfjs-dist/standard_fonts/FoxitSerif.pfb?url&no-inline'
import a54 from 'pdfjs-dist/standard_fonts/FoxitSerifBold.pfb?url&no-inline'
import a55 from 'pdfjs-dist/standard_fonts/FoxitSerifBoldItalic.pfb?url&no-inline'
import a56 from 'pdfjs-dist/standard_fonts/FoxitSerifItalic.pfb?url&no-inline'
import a57 from 'pdfjs-dist/standard_fonts/FoxitSymbol.pfb?url&no-inline'
import a58 from 'pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf?url&no-inline'
import a59 from 'pdfjs-dist/standard_fonts/LiberationSans-BoldItalic.ttf?url&no-inline'
import a60 from 'pdfjs-dist/standard_fonts/LiberationSans-Italic.ttf?url&no-inline'
import a61 from 'pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf?url&no-inline'
import a62 from 'pdfjs-dist/wasm/jbig2.wasm?url&no-inline'
import a63 from 'pdfjs-dist/wasm/openjpeg.wasm?url&no-inline'

export const pdfAssets: Record<string, string> = {
  'UniCNS-UCS2-H.bcmap': a0,
  'UniCNS-UCS2-V.bcmap': a1,
  'UniCNS-UTF16-H.bcmap': a2,
  'UniCNS-UTF16-V.bcmap': a3,
  'UniGB-UCS2-H.bcmap': a4,
  'UniGB-UCS2-V.bcmap': a5,
  'UniGB-UTF16-H.bcmap': a6,
  'UniGB-UTF16-V.bcmap': a7,
  'UniJIS-UCS2-H.bcmap': a8,
  'UniJIS-UCS2-V.bcmap': a9,
  'UniJIS-UTF16-H.bcmap': a10,
  'UniJIS-UTF16-V.bcmap': a11,
  'UniKS-UCS2-H.bcmap': a12,
  'UniKS-UCS2-V.bcmap': a13,
  'UniKS-UTF16-H.bcmap': a14,
  'UniKS-UTF16-V.bcmap': a15,
  'GB-EUC-H.bcmap': a16,
  'GB-EUC-V.bcmap': a17,
  'GBK-EUC-H.bcmap': a18,
  'GBK-EUC-V.bcmap': a19,
  'GBKp-EUC-H.bcmap': a20,
  'GBKp-EUC-V.bcmap': a21,
  'GBK2K-H.bcmap': a22,
  'GBK2K-V.bcmap': a23,
  'B5pc-H.bcmap': a24,
  'B5pc-V.bcmap': a25,
  'ETen-B5-H.bcmap': a26,
  'ETen-B5-V.bcmap': a27,
  '90ms-RKSJ-H.bcmap': a28,
  '90ms-RKSJ-V.bcmap': a29,
  '90msp-RKSJ-H.bcmap': a30,
  '90msp-RKSJ-V.bcmap': a31,
  'EUC-H.bcmap': a32,
  'EUC-V.bcmap': a33,
  'KSC-EUC-H.bcmap': a34,
  'KSC-EUC-V.bcmap': a35,
  'KSCms-UHC-H.bcmap': a36,
  'KSCms-UHC-V.bcmap': a37,
  'H.bcmap': a38,
  'V.bcmap': a39,
  'UniJIS-UCS2-HW-H.bcmap': a40,
  'UniJIS-UCS2-HW-V.bcmap': a41,
  'KSCms-UHC-HW-H.bcmap': a42,
  'KSCms-UHC-HW-V.bcmap': a43,
  'Adobe-CNS1-UCS2.bcmap': a44,
  'Adobe-GB1-UCS2.bcmap': a45,
  'Adobe-Japan1-UCS2.bcmap': a46,
  'Adobe-Korea1-UCS2.bcmap': a47,
  'FoxitDingbats.pfb': a48,
  'FoxitFixed.pfb': a49,
  'FoxitFixedBold.pfb': a50,
  'FoxitFixedBoldItalic.pfb': a51,
  'FoxitFixedItalic.pfb': a52,
  'FoxitSerif.pfb': a53,
  'FoxitSerifBold.pfb': a54,
  'FoxitSerifBoldItalic.pfb': a55,
  'FoxitSerifItalic.pfb': a56,
  'FoxitSymbol.pfb': a57,
  'LiberationSans-Bold.ttf': a58,
  'LiberationSans-BoldItalic.ttf': a59,
  'LiberationSans-Italic.ttf': a60,
  'LiberationSans-Regular.ttf': a61,
  'jbig2.wasm': a62,
  'openjpeg.wasm': a63,
}
