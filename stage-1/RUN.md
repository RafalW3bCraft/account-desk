# Exposure — stage 1

An HTTP service for the Exposure challenge (spec: `challenges/exposure/spec/stage-1.md`).
Python 3.12 standard library only; state lives in SQLite on the container's own disk, so
it survives a restart of the container, including one that kills the process.

## Build

```sh
docker build -t exposure-stage-1 stage-1
```

## Run

```sh
docker run -d --name exposure -p 127.0.0.1:8080:8080 -e PORT=8080 exposure-stage-1
```

The service listens on `$PORT` (8080 by default) and needs no other configuration.
`GET /health` answers `200 {"status": "ok"}` once it is ready. State is written to
`/data/exposure.db` inside the container; set `STATE_DIR` to move it.

## Stop

```sh
docker rm -f exposure
```
