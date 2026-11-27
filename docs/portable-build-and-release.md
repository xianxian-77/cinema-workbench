# Build and runtime preparation

Install the pinned dependencies with npm ci using Node.js 22.13 or newer. The build compiles the Electron main process, isolated preloads, React renderer and Three.js workstation. Desktop development and release packaging use different output directories.

The package scripts include macOS packaging and separate preparation of OpenFilm, its browsers and other optional runtimes. The Windows source includes [a local launch script](../start-windows.cmd) for a built development checkout. Start with the [root setup instructions](../README.md).
