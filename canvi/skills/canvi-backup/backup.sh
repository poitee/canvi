#!/bin/bash
# A fleet is a trusted shell file. Its machine functions take a command
# string and carry standard input to the named machine.
set -euo pipefail
umask 077
. "${CANVI_FLEET:-$HOME/.config/canvi/fleet}"
: "${server:?set server in ~/.config/canvi/fleet}"
: "${machines:?set machines in ~/.config/canvi/fleet}"
op=copy
if [ "$#" -gt 0 ]; then case $1 in copy|list|restore) op=$1; shift ;; esac; fi

# Validate all destinations before writing even the first one. A helper
# function in the fleet file is not necessarily a destination.
set -f
configured=($machines)
set +f
names='^canvi-[0-9]{8}-[0-9]{6}(-[a-zA-Z0-9]{10})?\.tar\.gz$'
targets=("$@")
if [[ $op == restore ]]; then
  [ "$#" -eq 2 ] || { echo 'usage: canvi backup restore MACHINE BACKUP' >&2; exit 2; }
  [[ $2 =~ $names ]] || { echo 'the backup must be named canvi-TIMESTAMP.tar.gz' >&2; exit 2; }
  targets=("$1")
elif [ "$#" -eq 0 ]; then
  targets=("${configured[@]}")
fi
for m in "${targets[@]}"; do
  if [[ ! $m =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ || " ${configured[*]} " != *" $m "* ]] || ! declare -F -- "$m" >/dev/null; then
    echo "FAIL $m is not a machine in the fleet file" >&2
    exit 2
  fi
done
if [[ $op == copy ]]; then
  declare -F -- "$server" >/dev/null || { echo 'Missing fleet server function' >&2; exit 2; }
  echo 'Warning: fleet archives are unencrypted and include the content-signing key.' >&2
  stamp=$(date -u +%Y%m%d-%H%M%S)
  [[ $stamp =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 1
fi

# Only fixed actions and validated basenames go into the remote command.
# Evaluate HOME there, never interpolate a remote path into a shell program.
canvi_remote() {
  "$m" "bash -s -- $*" <<'REMOTE'
set -euo pipefail
umask 077
export LC_ALL=C
base="$HOME/.local/share"
dir="$base/canvi/backups"
[[ ! -L $dir ]] || { echo 'Refusing a symlink as backup directory' >&2; exit 1; }
if [[ $1 == list && ! -d $dir ]]; then echo '(no backups yet)'; exit 0; fi
if [[ $1 == stage ]]; then mkdir -p "$dir"; fi
cd "$dir"

verify() {
  # A Canvi store contains only directories and regular files. Never
  # unpack a link, device or socket from a damaged or substituted copy.
  [[ -f $1 && ! -L $1 ]] && gzip -t "$1" &&
    tar -tvzf "$1" | awk '/^[-d]/ { next } { bad=1 } END { exit (bad || !NR) }'
}

case $1 in
  stage) mktemp .canvi-XXXXXXXXXX; exit ;;
  discard) rm -f -- "$2"; exit ;;
  restore)
    verify "$2" || { echo 'Missing, invalid or unsafe archive' >&2; exit 1; }
    parent="$base/canvi-restores"
    dest="$parent/${2%.tar.gz}"
    [[ ! -L $parent ]] || { echo 'Refusing a symlink as restore directory' >&2; exit 1; }
    mkdir -p "$parent"
    mkdir "$dest" || { echo 'Recovery folder already exists or could not be created' >&2; exit 1; }
    if ! tar --no-same-owner --no-same-permissions -xzf "$2" -C "$dest"; then
      rm -rf -- "$dest"
      exit 1
    fi
    chmod 700 "$dest"
    echo "Restored to $dest"
    exit ;;
  publish)
    verify "$2" || { echo 'Invalid or unsafe archive' >&2; exit 1; }
    name="canvi-$3.tar.gz"
    if [[ -e $name || -L $name ]]; then name="canvi-$3-${2#.canvi-}.tar.gz"; fi
    # The hard link publishes a complete file without replacing a copy
    # created by a competing backup in the same second.
    [[ ! -e $name && ! -L $name ]] || exit 1
    ln "$2" "$name"
    rm -f -- "$2"
    ls -lh "$name" ;;
  list) ;;
  *) exit 2 ;;
esac

# Restrict retention to plain files with exact archive names. Sorting
# those names by modification time also works with older fleet copies.
files=()
for file in canvi-*.tar.gz; do
  if [[ -f $file && ! -L $file && $file =~ ^canvi-[0-9]{8}-[0-9]{6}(-[a-zA-Z0-9]{10})?\.tar\.gz$ ]]; then
    files+=("$file")
  fi
done
if [[ $1 == list ]]; then
  if (( ${#files[@]} )); then ls -lht "${files[@]}"; else echo '(no backups yet)'; fi
elif (( ${#files[@]} > 10 )); then
  ls -1t "${files[@]}" | tail -n +11 | while IFS= read -r old; do rm -f -- "$old"; done
fi
REMOTE
}

canvi_copy() (
  stage=$(canvi_remote stage)
  [[ $stage =~ ^\.canvi-[a-zA-Z0-9]{10}$ ]] || { echo 'Invalid staging name' >&2; exit 1; }
  trap 'canvi_remote discard "$stage"' EXIT
  # Wait for both ends of the pipe before even attempting publication.
  "$server" 'tar -czf - --exclude="./blobs/tmp-*" --exclude="./backups" -C "$HOME/.local/share/canvi" .' </dev/null |
    "$m" "cat > \"\$HOME/.local/share/canvi/backups/$stage\""
  echo "== $m · canvi-$stamp"
  canvi_remote publish "$stage" "$stamp"
  trap - EXIT
)

for m in "${targets[@]}"; do
  case $op in
    copy) canvi_copy ;;
    list) echo "== $m"; canvi_remote list ;;
    restore)
      canvi_remote restore "$2"
      echo "The live canvas was not changed. Review the restored folder before pointing canvi serve --data at it." ;;
  esac
done
if [[ $op == copy ]]; then echo 'Backup complete.'; fi
