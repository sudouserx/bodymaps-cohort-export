# Export cohort: a concept for the BodyMaps library

A working prototype by Ebrahim Aliyou Wudu for the BodyMaps Developer application. Not an official BodyMaps page.

## Who it is for, and what they cannot do today

The BodyMaps library lets anyone filter 9,901 PanTS CT scans by tumor, CT phase, sex, age, scanner and country. Then the trail stops: there is no way to take the filtered set away.

- **A clinician or student using the library** can see the scans but has no list to hand to a collaborator, and no script to get the files.
- **A machine-learning researcher** can rebuild the filter in pandas from `metadata.xlsx` and write download patterns. That takes about ten minutes, but it gives none of what follows.

What this adds, that a pandas filter does not:

1. **A guard on the official test set.** Arterial-phase scans of women with a pancreatic tumor: 49 scans, and 4 of them (PanTS_00009001 and above) belong to the official PanTS test set. Nothing warns you today. The page does, and excludes them in one click. Training on test scans makes results on the PanTS benchmark incomparable.
2. **A cohort you can reproduce and check.** A share link that reopens the same filters at the same dataset revision. A cohort ID computed from the scan IDs alone, so a co-author or reviewer can confirm they have exactly the same scans. Scripts pinned to that revision.
3. **The license and citation where the data is used.** The two official PanTS sources currently disagree on the license (CC BY-NC-SA 4.0 on Hugging Face, CC BY-NC-ND 4.0 in the GitHub LICENSE), and the page says so. The BibTeX is one click away.
4. **Only the scans you need.** Per-case scripts for the public `BodyMaps/iPanTSMini` copy. For the 49 scans above that is 2.24 GB, against the standard release's ten archives (346 GB, all ten needed).

## Run it

Open `dist/cohort-export.html` in Chrome, Edge or Firefox. It reads the dataset's current revision from Hugging Face, then the public metadata (about 1.3 MB) at exactly that revision. If that fails, it offers to read a `metadata.xlsx` you downloaded yourself.

To work on the code, open `index.html` (it loads the three files in `src/`), then run `python3 build.py` to rebuild the single-file version.

## Checked against the real data

On 8 Dec 2026, at revision `0254c14` of `BodyMaps/iPanTSMini`, through the Hugging Face API:

| | Scans | Files | Estimated by the page | Real size |
| --- | ---: | ---: | ---: | ---: |
| Tumor, arterial, female | 49 | 1,470 | 2.30 GB | 2.24 GB |
| Same, test scans excluded | 45 | 1,350 | 2.13 GB | 2.08 GB |

Each scan has 30 files: `ct.nii.gz`, `combined_labels.nii.gz` and 28 per-organ masks. Listing the 98 folders of the 49 scans took 4 seconds. The size estimate was 2.6% high for the cohort (median error 3.4% per scan).


## Test it

```bash
node --test test/*.test.js           # 15 tests: xlsx reading, normalization, filters, splits,
                                     # share links with revision, cohort ID, pinning,
                                     # size model, CSV, bash script
pip install huggingface_hub
python3 test/test_python_script.py   # runs the generated Python script against a fake
                                     # Hugging Face API: it lists only the cohort's folders,
                                     # at the pinned revision, and downloads exactly their files
```

## How it works

| File | What it does |
| --- | --- |
| `src/xlsx-lite.js` | Reads `metadata.xlsx` without a library. An .xlsx file is a ZIP of XML files; this finds the two it needs and inflates them with the browser's built-in `DecompressionStream`. |
| `src/cohort.js` | All the logic, with no page code, so Node can test it: normalizing messy fields, filtering, summaries, the size model, the cohort ID, and the generated files. |
| `src/app.js` | Connects that logic to the page. Plain DOM, no framework, so it runs from a file. |

Choices worth explaining:

- **Filters.** A PanTS subset of the library's `SearchFilters` (`PanTS-Demo/src/helpers/search.ts`): tumor, sex, age buckets, manufacturer, CT phase and site nationality, plus one new key, `split`. The library's `dataset`, `tumorType` and `year` keys are left out because this prototype covers PanTS only.
- **The official split.** Training is PanTS_00000001 to PanTS_00009000 and test is PanTS_00009001 to PanTS_00009901. The PanTS README gives the sizes (9,000 and 901); the ranges are in the repository's own scripts: `download_PanTS_label.sh` lines 20 and 34, and the test archive name `PanTSMini_ImageTe_00009001_00009901.tar.gz` in `download_PanTS_data.sh` line 28 ([MrGiovanni/PanTS](https://github.com/MrGiovanni/PanTS), commit `b11e88a`).
- **Honest data.** About half the PanTS rows have no sex, age or scanner recorded, so "Not recorded" is a filter option and the summary says what share of the cohort has each field. Countries are only filterable when the source dataset came from one country; pooled sources are labelled "Multi-country source", because the scan's own country is not recorded.
- **Cohort ID and revision are separate.** The cohort ID is the first 12 hex characters of SHA-256 of `PanTS cohort` and the sorted scan IDs, one per line, so it does not change when an unrelated commit lands. The revision is a separate pin, carried in the share link (`rev=<sha>`) and in every script. The page reads the revision first and then the metadata at that revision, so the list and the pin always describe the same version. If the revision cannot be read, the page and the scripts say they are not pinned.
- **Why pin at all.** BodyMaps can write annotators' corrected masks back into the dataset folders (`flask-server/services/dataset_publish.py`). Labels can therefore change between revisions, and the pin records which labels a model was trained on.
- **Two scripts, on purpose.** The Python script lists only the cohort's own folders (two small requests per scan) and downloads each file by name; its `--dry-run` prints the file count and total size. The bash script is one `hf download` call. It is simpler, but the CLI lists every file in the repository first: about 297,000 files in roughly 300 pages, about two minutes before the download starts.
- **Size model.** Fitted on 40 random cases on 6 Dec 2026: images about 1.175 bytes per voxel, the 29 mask files about 0.168 bytes per voxel plus 0.17 MB. The page labels it an estimate and offers an exact check for cohorts of up to 60 scans. That check is tied to the cohort, mask choice and revision it started with, and drops its result if the filters change while it runs.

## How this would land in BodyMaps

The site deliberately does not serve dataset files: `/api/download/<id>` returns 403 "Segmentation downloads are disabled." for everyone but admins, and `tests/functional/test_guest_gating.py` checks it. This design keeps that policy. The server returns only scan IDs and metadata; the files come from the lab's own public copy on Hugging Face.

A first pull request would be small:

1. **Backend:** `GET /api/cohort/export` taking the same query parameters as `/api/search`. It returns the matching IDs and fields, behind the existing sign-in gate (`api/access_policy.py`).
2. **Frontend:** an "Export cohort" button in `LibraryHeader`, next to Browse all, Shuffle Cases and Saved. It opens this panel as a dialog, reusing the library's current filters.
3. **Data registry:** one place that records, for each dataset (PanTS, CancerVerse, AbdomenAtlas), its per-case repository, license, citation and official splits.
4. **Tests:** Vitest for the panel and pytest for the endpoint, like the rest of the codebase.

Then extend it to CancerVerse and AbdomenAtlas, and to saved cohorts that follow a signed-in researcher across devices (today's bookmarks live only in the browser).

## Design

The page takes its colours from `PanTS-Demo/src/styles/brand.css` and the app shell, and uses the same self-hosted IBM Plex font files the app ships (`fonts/`, SIL Open Font License), because `BRANDING.md` asks for no external font hosts. Filters sit in a rail like the app's sidebar. The page has loading, empty, error and full states, keyboard support for its radio groups and tabs, and works from 320 px wide.

## Sources

- PanTS metadata and per-case files: [BodyMaps/iPanTSMini](https://huggingface.co/datasets/BodyMaps/iPanTSMini) (CC BY-NC-SA 4.0 according to its card)
- Standard download and official splits: [MrGiovanni/PanTS](https://github.com/MrGiovanni/PanTS) (CC BY-NC-ND 4.0 according to its LICENSE file)
- Library filters, download policy and label publishing: [BodyMaps/BodyMaps-website](https://github.com/BodyMaps/BodyMaps-website) (commit `0e71755`, 7 Dec 2026)
- Citation: Li et al., "PanTS: The Pancreatic Tumor Segmentation Dataset", NeurIPS 2025 Datasets and Benchmarks Track

Code: MIT license. IBM Plex fonts: SIL Open Font License 1.1. The data belongs to its authors and is not covered by this license; this tool only reads public metadata and writes download instructions.
