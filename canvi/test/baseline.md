# Canvi browser and server baseline

On Linux use Go, Node 22 or later, and the same Chromium build for both sets of measurements. From the Go module directory, set `CHROME` to a browser executable if `chromium` is not on PATH.

```sh
go build -o canvi .
node test/e2e.mjs
node test/baseline.mjs > previous.jsonl
# After a change, rebuild before collecting a second sample.
go build -o canvi .
node test/baseline.mjs > current.jsonl
node test/compare-baseline.mjs previous.jsonl current.jsonl
```

The benchmark starts a fresh loopback server, temporary data directory and browser profile for each sample. The board opens in two independent profiles and checks both roles. The CLI writes fixtures directly to the disposable server. Nothing is published to the configured Canvi instance. Results contain the local hostname. Store them privately.

Each run measures three scenarios.

- **Idle** opens an empty gallery and waits for the empty state and creation control.
- **Gallery** creates 1,000 documents, opens the first 50 results and waits for a preview to load.
- **Board** opens 500 boxes as the owner and a second editor. Both must see all 500 shapes. The second editor pans while the owner remains connected.

The default is three runs. Set `RUNS` to increase it. Keep the host, power profile, background workload, browser and Node versions stable between samples.

## What the numbers mean

- `readyMs` starts after launching Chromium and preparing the data. It includes tab creation, navigation and readiness checks at 100 ms intervals. This measures the time a test can first use the view. Small timing differences can reflect polling.
- `loadBytes` counts bidirectional browser traffic through a loopback TCP proxy through readiness plus 1.5 seconds. The proxy excludes fixture generation, browser automation and external services.
- `loadCpuMs` covers the same period for the Go server. `serverMiB` is its resident memory after a further three seconds. These exclude the browser and test runner.
- `idleCpuPct` and `idleBytes` cover those three seconds. CPU is relative to one logical core and limited by the Linux process accounting tick. Zero means no activity measured in that short window.
- `panP50Ms` and `panP95Ms` are nearest-rank percentiles of 32 synthetic wheel events, measured from dispatch to the following animation frame after a verified transform change. This excludes hardware input and display latency. A background tab can suspend animation frames. Discard an interrupted series and rerun it with a Chrome profile that keeps the editor visible.

The comparator exits with status 1 when a majority of current samples exceed the prior median by more than 10% for any metric. For a zero baseline it reports repeated positive readings separately as above zero. Check noisy measurements with a longer run before acting. Compare each host with itself.

## Compare two gallery builds

Save the old executable outside the source directory before rebuilding the
candidate. Run the following from the module with both binaries on one host.

```sh
node test/baseline.mjs --gallery /path/to/previous/canvi > paired.jsonl
```

This mode alternates the order of the two binaries for ten rounds of each
gallery size. It polls readiness every 10 ms. Each sample uses a fresh browser
profile. Compare medians grouped by host, scenario and build. The general
comparator expects all three scenarios, so keep these paired results separate.

- `lists` counts list requests from the shell. `listCompleteMs` is when the
  last list response finished, measured from navigation start.
- `firstPaintMs` is Chromium's first contentful paint from navigation start.
  The gallery can show the search field before the cards are ready.
- `readyMs` still requires the empty state or the first 50 cards and a loaded
  preview. The run samples traffic, CPU and resident memory 1.5 seconds later
  and skips the subsequent idle window.

For the cost of preparing just the empty gallery’s scripts and styles, run
`go test -run '^$' -bench '^BenchmarkShellEncoding$' -benchmem`. The first
case includes construction of a fresh compression table. The repeat case
uses the prepared files. Neither case includes HTTP, fonts or browser work.

## Repeat a list navigation

For a Linux comparison of two builds that both support List view, run

```sh
RUNS=10 node test/navigation.mjs /path/to/previous/canvi ./canvi > navigation.jsonl
go test -run '^$' -bench '^BenchmarkGalleryList$' -benchmem -count=8 .
```

The browser test builds one disposable store with 1,000 documents and one
private control. It copies that fixture for each build, alternates launch
order and starts a fresh server and Chromium profile for each sample.
The server runs on loopback. Keep the output private since it names the host.

- `firstMs` includes the first gallery read after a health check on the new
  process. It excludes process startup. Files may be in the OS page cache.
- `warm` holds twelve repeated HTTP reads, followed by a rename. `afterMs`
  measures the next read and the test verifies the new title in both lists.
- `list` records the browser's request time. `dom` measures from sidebar click
  to 50 list entries in the document. `frame` ends at the second animation
  callback. It is sensitive to refresh timing and does not measure a display.
  Each of the eight navigations must issue one list request, open the expected
  route and show the renamed item without any preview frames.
- `rssKiB` samples only the server's resident memory at the end of each run.

Use a median within each run before comparing rounds. Check the ranges and
paired results. Discard interrupted comparisons. The Go benchmark exercises
the handler and permission filter without the browser, network or file setup.
Its time and allocations describe server work, not the full user experience.

For a full-text scan, `go test -run '^$' -bench '^BenchmarkColdSearch$' -benchmem`
searches 64 long documents for two words near their ends. It clears the
in-memory search cache before each pass, leaving the metadata index and
the operating system's page cache warm.
