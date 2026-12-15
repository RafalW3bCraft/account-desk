# Exposure — stage 2

An HTTP service for the Exposure challenge, stage 2 (spec: `challenges/exposure/spec/stage-2.md`;
stage 1 continues to apply). Python 3.12 standard library only; state lives in SQLite on the
container's own disk, so it survives a restart of the container, including one that kills the
process. The operations dashboard is served by the service itself at `/dashboard`.

## Build

```sh
docker build -t exposure-stage-2 stage-2
```

## Run

```sh
docker run -d --name exposure -p 127.0.0.1:8080:8080 -e PORT=8080 exposure-stage-2
```

The service listens on `$PORT` (8080 by default) and needs no other configuration.
`GET /health` answers `200 {"status": "ok"}` once it is ready; `GET /dashboard` is the
tokenless operations page, which asks for the ops token. State is written to
`/data/exposure.db` inside the container; set `STATE_DIR` to move it.

## Stop

```sh
docker rm -f exposure
```
