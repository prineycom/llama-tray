# llama-tray

A Windows system-tray app that starts, stops and watches llama.cpp's
`llama-server.exe`. The tray icon shows the server state: red when stopped,
amber while starting or stopping, green when running. The menu shows which
model is loaded.

## Requirements

- Windows
- Node.js 18 or newer
- A llama.cpp build whose `llama-server` supports router mode (`--models-preset`)

## Setup

1. Install the one dependency:

   ```
   cd node
   npm install
   ```

2. Edit `config.json`:

   | Key | Required | Meaning |
   |---|---|---|
   | `serverExe` | yes | Full path to `llama-server.exe` |
   | `host` | yes | `127.0.0.1` for this PC only. `0.0.0.0` exposes the server to your network with no password. |
   | `port` | yes | Port the server listens on |
   | `autoStart` | no (false) | Start the server when the tray starts |
   | `pollSeconds` | no (3) | How often the tray checks the server |

3. Edit `models.ini`. Each `[section]` is one model, and its name is the model
   id. Keys are `llama-server` flags without the leading `--`. Settings in
   `[*]` apply to every model. Add `load-on-startup = true` to the model that
   should load as soon as the server starts. If a model has an `mmproj` line,
   the file must exist, or that model will fail to load.

4. Run it:
   - `wscript llama-tray.vbs` starts it with no console window.
   - `node node/tray.js` starts it with a console, for debugging.
   - `powershell -ExecutionPolicy Bypass -File install.ps1` adds it to
     Windows Startup. If `host` is not loopback, it also adds a firewall rule
     for the port (this part needs an Administrator prompt).

## How it works

The tray runs:

```
llama-server --models-preset models.ini --models-max 1 --host <host> --port <port>
```

The server knows every model in `models.ini` but keeps only one in memory.
Pick a model from the llama.cpp WebUI, or send its id as the `model` field in
an API request. The server unloads the current model and loads the new one.
Any client that can reach the server can cause this switch.

Server output goes to `server.log` next to `config.json`. The file is renamed
to `server.log.old` when it grows past 10 MB.

**Stop** only stops a server this tray started. If a server was already
running on the port, the tray shows it as running, but Stop and Restart are
disabled.

## Credits

This project is a fork. The original is
[prineycom/llama-tray](https://github.com/prineycom/llama-tray), which was
then forked as
[KIFFCollective/llama-tray](https://github.com/KIFFCollective/llama-tray).
The git history keeps the original authors' commits.

The upstream repositories have no license file, so their code is not
licensed for redistribution. Ask the original author before publishing this
fork.
