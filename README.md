# Exposure — a dark-factory submission

**Team:** Void Band — three Band Desktop seats: Planner, Builder, Checker.
**Track:** exposure.
**Factory:** see `FACTORY.md`; seat mandates in `mandates/`; the room log in `room.json`.

## What is here

| Path | What it is |
|---|---|
| `stage-1/` … `stage-4/` | One complete, buildable service per stage. Each holds that stage's solution only. |
| `mandates/` | One mandate per seat, naming the harness and model it runs. |
| `room.json` | The full Band session for the run that built these folders. |
| `usage.json` | Token use per model, read from the seats' session logs. |
| `FACTORY.md` | How the factory works, what it cost, and how it catches bad work. |

## Reading the stages

Each `stage-N/` is the previous folder carried forward and widened to that stage's spec. Start
at `stage-1/` and read `RUN.md` in each folder to build and start it. The service is plain
Python over HTTP and needs no service outside its own image.

## Running a stage

```sh
cd stage-1
docker build -t exposure-stage1 .
docker run --rm -e PORT=8080 -p 8080:8080 exposure-stage1
curl -s localhost:8080/health
```

`RUN.md` in each folder repeats this with the folder's own details.
