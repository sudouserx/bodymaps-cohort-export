"""Runs the generated Python download script against a fake Hugging Face API,
without touching the network, and checks what it would list and download.

Run with:  python3 test/test_python_script.py   (needs: pip install huggingface_hub)
"""
import io
import json
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path

from huggingface_hub.hf_api import RepoFile, RepoFolder

ROOT = Path(__file__).resolve().parent.parent
SHA = "0254c148f3c05fd3913e42d16982b010a048167c"
IDS = ["PanTS_00000001", "PanTS_00000049", "PanTS_00009500"]

NODE = """
const C = require('./src/cohort.js');
const cases = %s.map(id => ({ id }));
const meta = m => ({ description: 't', n: 3, size: '1 GB', bytes: 1, cohortId: 'abc123def456', revision: '%s', includeMasks: m, created: 'x' });
console.log(JSON.stringify([C.makePython(cases, meta(true)), C.makePython(cases, meta(false))]));
""" % (json.dumps(IDS), SHA)
with_masks, images_only = json.loads(subprocess.check_output(["node", "-e", NODE], cwd=ROOT))

# A slice of the real iPanTSMini layout: 30 files per case in the real repo.
REPO = {
    "image_only/PanTS_00000001/ct.nii.gz": 40_000_000,
    "mask_only/PanTS_00000001/combined_labels.nii.gz": 1_000_000,
    "mask_only/PanTS_00000001/segmentations/aorta.nii.gz": 200_000,
    "image_only/PanTS_00000049/ct.nii.gz": 30_000_000,
    "mask_only/PanTS_00000049/combined_labels.nii.gz": 900_000,
    "image_only/PanTS_00009500/ct.nii.gz": 20_000_000,
    "mask_only/PanTS_00009500/combined_labels.nii.gz": 800_000,
    "image_only/PanTS_00000002/ct.nii.gz": 1,     # not in the cohort
    "image_only/PanTS_00000010/ct.nii.gz": 1,     # prefix trap for PanTS_0000001*
    "metadata.xlsx": 1,
}


class FakeApi:
    calls = []

    def list_repo_tree(self, repo_id, path_in_repo=None, *, recursive=False, repo_type=None, revision=None, **kw):
        FakeApi.calls.append((repo_id, path_in_repo, recursive, repo_type, revision))
        assert path_in_repo, "must never list the whole repository"
        prefix = path_in_repo.rstrip("/") + "/"
        out = [RepoFolder(path=path_in_repo, oid="d")]
        out += [RepoFile(path=p, size=n, oid="x") for p, n in REPO.items() if p.startswith(prefix)]
        return out


def run(script, argv):
    FakeApi.calls = []
    downloads = []

    def fake_download(repo_id, filename, *, repo_type=None, revision=None, local_dir=None, **kw):
        downloads.append((repo_id, filename, repo_type, revision, local_dir))
        return filename

    compile(script, "download_cohort.py", "exec")  # the real script must compile
    patched = script.replace("from huggingface_hub import HfApi, hf_hub_download\n", "")
    namespace = {"__name__": "not_main", "HfApi": FakeApi, "hf_hub_download": fake_download}
    exec(patched, namespace)
    out = io.StringIO()
    with redirect_stdout(out):
        namespace["main"](argv)
    return out.getvalue(), downloads


# Dry run: lists only the cohort's folders, at the pinned revision, downloads nothing.
text, downloads = run(with_masks, ["--dry-run"])
assert downloads == [], downloads
assert len(FakeApi.calls) == 6, FakeApi.calls  # 3 scans x 2 folders
assert all(c[0] == "BodyMaps/iPanTSMini" and c[2] is True and c[3] == "dataset" and c[4] == SHA for c in FakeApi.calls)
assert {c[1] for c in FakeApi.calls} == {f"{d}/{i}" for i in IDS for d in ("image_only", "mask_only")}
assert text.startswith("3 scans, 7 files, 0.09 GB at revision 0254c14"), text
print("ok: dry run ->", text.strip())

# Real run: downloads exactly the cohort's files, nothing else, into the default folder.
text, downloads = run(with_masks, [])
got = {d[1] for d in downloads}
want = {p for p in REPO if any(f"/{i}/" in p for i in IDS)}
assert got == want, sorted(got ^ want)
assert all(d[2] == "dataset" and d[3] == SHA and d[4] == "pants_cohort_abc123def456" for d in downloads)
print("ok: with masks ->", len(got), "files")

text, downloads = run(images_only, ["/data/out"])
assert {d[1] for d in downloads} == {f"image_only/{i}/ct.nii.gz" for i in IDS}
assert all(d[4] == "/data/out" for d in downloads)
assert all(c[1].startswith("image_only/") for c in FakeApi.calls)
print("ok: images only ->", len(downloads), "files")

print("all python-script checks passed")
sys.exit(0)
