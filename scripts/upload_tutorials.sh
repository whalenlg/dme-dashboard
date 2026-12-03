#!/usr/bin/env bash
# ============================================================
#  upload_tutorials.sh — put tutorial videos on the "tutorials" release of
#  the public release repo, where the TUTORIAL VIDEOS page plays them from
#  (see src/tutorials.js)
#
#  Usage: scripts/upload_tutorials.sh --from <folder> [<id> ...]
#         scripts/upload_tutorials.sh <video.mp4> [<name.mp4>=<video.mp4>] ...
#
#  --from: every video of src/tutorials.js (or only those ids), each entry's
#  final cut ("source", found anywhere under <folder>) uploaded as its
#  "file". Stops before uploading anything if a source is missing.
#
#    scripts/upload_tutorials.sh rom-compare.mp4
#    scripts/upload_tutorials.sh rom-compare.mp4=~/Movies/rom_compare_v5.mp4
#
#  A plain path is uploaded under its own file name; NAME=PATH uploads PATH
#  as NAME (the "file" of its entry in src/tutorials.js). An asset of that
#  name already there is replaced.
#
#  The release is made the first time, as a prerelease that is never the
#  repo's "latest": the installers and the manual take the newest version
#  from /releases/latest, which must stay a v* release.
#
#  The upload sets Content-Type: video/mp4 (GitHub serves an asset with the
#  type it was uploaded with, and Safari won't play application/octet-stream).
#
#  Needs the GitHub CLI (gh), signed in with write access to the repo.
# ============================================================
set -euo pipefail

REPO="${TUTORIAL_REPO:-whalenlg/dmeklr-lite}"
TAG="${TUTORIAL_TAG:-tutorials}"

[ $# -gt 0 ] || { sed -n '3,20p' "$0" | sed 's/^#  \{0,1\}//'; exit 1; }

# --from <folder> [ids]: NAME=PATH pairs from src/tutorials.js's entries
if [ "$1" = "--from" ]; then
    [ $# -ge 2 ] && [ -d "$2" ] || { echo "upload_tutorials: --from needs a folder" >&2; exit 1; }
    dir="$2"; shift 2
    list="$(dirname "$0")/../src/tutorials.js"
    pairs=()
    while IFS='|' read -r id file src; do
        if [ $# -gt 0 ]; then case " $* " in *" $id "*) ;; *) continue ;; esac; fi
        path=$(find "$dir" -name "$src" -type f | head -1)
        [ -n "$path" ] || { echo "upload_tutorials: $id: no $src under $dir" >&2; exit 1; }
        pairs+=("$file=$path")
    done < <(sed -nE "s/.*id: '([^']+)', file: '([^']+)', source: '([^']+)'.*/\1|\2|\3/p" "$list")
    [ ${#pairs[@]} -gt 0 ] || { echo "upload_tutorials: no matching entries in $list" >&2; exit 1; }
    set -- "${pairs[@]}"
fi
command -v gh >/dev/null || { echo "upload_tutorials: needs the GitHub CLI (gh)" >&2; exit 1; }

if ! gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
    echo "+ making release $TAG on $REPO"
    gh release create "$TAG" --repo "$REPO" --prerelease --latest=false \
        --title "Tutorial videos" \
        --notes "The videos the dashboard's TUTORIAL VIDEOS page plays. Not a version of the simulator: install one of the v* releases."
fi
ID=$(gh api "repos/$REPO/releases/tags/$TAG" --jq .id)

for arg in "$@"; do
    if [[ "$arg" == *=* ]]; then name="${arg%%=*}"; path="${arg#*=}"; else name="$(basename "$arg")"; path="$arg"; fi
    path="${path/#\~/$HOME}"
    [ -f "$path" ] || { echo "upload_tutorials: no file $path" >&2; exit 1; }
    case "$name" in
        *.mp4) type=video/mp4 ;; *.webm) type=video/webm ;; *.mov) type=video/quicktime ;;
        *.vtt) type=text/vtt ;; *) type=application/octet-stream ;;
    esac
    old=$(gh api "repos/$REPO/releases/$ID/assets?per_page=100" --jq ".[] | select(.name == \"$name\") | .id")
    if [ -n "$old" ]; then
        echo "+ replacing $name"
        gh api -X DELETE "repos/$REPO/releases/assets/$old" >/dev/null
    fi
    echo "+ uploading $path as $name ($type, $(du -h "$path" | cut -f1))"
    gh api -X POST "https://uploads.github.com/repos/$REPO/releases/$ID/assets?name=$name" \
        -H "Content-Type: $type" --input "$path" --jq '"  " + .browser_download_url'
done
