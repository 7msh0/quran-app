# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `tsrs` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

## Offline use

The Quran text and Alafasy ayah audio URLs are bundled in `src/data/quran.json`, so reading and surah browsing do not need a network connection. Download all recitations from the surah list before going offline to make listening available without a connection.

Track and tasmee use the bundled Arabic Vosk MGB2 model at `public/models/vosk-model-ar-mgb2-0.4.tar`. The [Vosk model listing](https://alphacephei.com/vosk/models) identifies it as Apache License 2.0.

## Android build

After installing dependencies and ensuring the bundled model archive is present:

```powershell
npm run build
npx cap sync android
cd android
.\gradlew.bat assembleDebug
```
