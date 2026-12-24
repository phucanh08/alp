// Preloaded (NODE_OPTIONS=--require) for the Windows build in the Linux container.
//
// To embed the NSIS uninstaller, electron-builder runs the 32-bit installer under wine on Linux.
// Docker Desktop on Apple silicon emulates x86_64 with Rosetta, which cannot run 32-bit code, so
// wine crashes. On macOS electron-builder reads the uninstaller out of the installer instead
// (UninstallerReader); this makes it take that path.
const macosVersion = require(
  require.resolve("app-builder-lib/out/util/macosVersion.js", { paths: [process.cwd()] }),
);
macosVersion.isMacOsCatalina = () => true;
