# Capability third-party notices

Each capability that ships third-party code, models or fonts, or downloads a model, adds one file here, named after the
capability (for example `documents.md`), with the component, its version, its licence and the full licence text where
the licence asks for it. `electron-builder.shared.yml` copies this folder into the installed app as
`resources/THIRD-PARTY-APP-CAPABILITY-NOTICES`.

- [documents.md](documents.md): the documents capability (making and editing PDF files, including the code bundled
  inside @pdf-lib/fontkit).
- [vision.md](vision.md): the vision capability (background removal with ONNX Runtime Web, the notices of the
  components inside ONNX Runtime, and the IS-Net model it downloads).
