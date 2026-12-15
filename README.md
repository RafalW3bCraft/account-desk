# Exposure — a dark-factory submission

**Team:** void — three Band Desktop seats: Planner, Builder, Checker.
**Track:** exposure.
**Factory:** see `FACTORY.md`; seat mandates in `mandates/`; the room log in `room.json`.

## What is here

| Path | What it is |
|---|---|
| `stage-1/` … `stage-4/` | One complete, buildable service per stage. Each holds that stage's solution only. |
| `mandates/` | One mandate per seat, naming the harness and model it runs. |
| `room.json` | The full Band session for the run that built these folders (unchanged export). |
| `usage.json` | Token use per model, read from the seats' session logs. |
| `FACTORY.md` | How the factory works, what it cost, and how it catches bad work. |

## Reading the stages

Each `stage-N/` is the previous folder carried forward and widened to that stage's spec. Start
at `stage-1/` and read `RUN.md` in each folder to build and start it. The service is plain
Python over HTTP and needs no service outside its own image.

## Requirements

- Docker Engine with a reachable daemon (`docker info` succeeds)
- Nothing else to build or run a stage: each image installs its own dependencies at build
  time and needs no outbound network at run time
- Python 3.12+ only if you also want to run the organizer harness below

## Running a stage

```sh
cd stage-1
docker build -t exposure-stage1 .
docker run --rm -e PORT=8080 -p 8080:8080 exposure-stage1
curl -s localhost:8080/health
```

`RUN.md` in each folder repeats this with the folder's own details. Each stage serves
`GET /health` on `PORT` (default `8080`) and keeps its state in SQLite inside the container's
`/data` directory, so a restart of the container preserves every answer already given.

## Reproducing the judged result

The organizer harness is the only external tool needed; it is not part of this repository.

```sh
# from a checkout of this repository at the judged commit
git clone https://github.com/RafalW3bCraft/account-desk.git account-desk
git -C account-desk rev-parse HEAD        # compare with the recorded judged commit

# offline layout/gate check
python -m harness check account-desk --track exposure

# build and test every folder, exactly as judged (isolated network, no outbound)
python -m harness run --track exposure --repo account-desk --all --mode isolated
```

`harness run --stage N` builds `stage-N/` and runs every earlier stage's suite against it, then
the next stage's suite as an overshoot probe (which is expected to fail). The line that
matters is `claimed stage: N`.

## Evidence

- `room.json` is the unchanged Band full-session download (`scope: full`) for the run that
  produced these folders; it is the record that the code came out of the room.
- `usage.json` was produced with `python -m harness usage <workspace>` and covers the three
  seats only.
- `FACTORY.md` records the measured cost, the defects the review caught, and what failed.
- After the room closed, the operator made the dashboard's row layout responsive at phone
  widths and added the repository's `LICENSE`; no service behaviour changed.

## License

[MIT](LICENSE).
