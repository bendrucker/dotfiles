#!/usr/bin/env zsh
#
# Install ah, the agent host (github.com/david-crespo/ah), at a pinned commit.
# ah has no releases and runs from its checkout, which links jjack from a
# sibling checkout, so both are cloned side by side and held at a commit. Move
# a pin forward by editing it here. AH_REV and JJACK_REV try another commit
# without an edit. ah commits after b0632bc take @oxide/skepsis from a sibling
# checkout of skepsis (file:../../oxide/skepsis), which npm ci can't install.
#
# The server runs from macos/mise.ah.toml once this has finished an install.

set -e

cd "${0:A:h}"

ah_rev="${AH_REV:-b0632bc3af5c042c1e09064c8c9a31a3334de1ce}"
jjack_rev="${JJACK_REV:-9b3f66cab5c795e91f14f4e04e39c5d86c6f1502}"

# ah drives Rex and opens native windows, and supports only macOS.
[[ "$(uname -s)" == Darwin ]] || exit 0

# macos/mise.ah.toml and mise/miserc.toml.tera name these paths too.
root="$HOME/.local/share/ah"
bin_dir="$HOME/.local/bin"
stamp="$root/ah/node_modules/.dotfiles-install"

# shellcheck source=../scripts/shell/git-sync.sh
source ../scripts/shell/git-sync.sh

# Succeed when dir can move to rev. A checkout with local changes stays where
# it is, since someone may be working in it.
movable() {
  local dir=$2 rev=$3

  [[ -e $dir ]] || return 0
  if [[ ! -e $dir/.git ]]; then
    echo "✗ $dir is not a git checkout; leaving it alone" >&2
    return 1
  fi
  [[ "$(git -C "$dir" rev-parse HEAD)" == "$rev" ]] && return 0
  if [[ -n "$(git -C "$dir" status --porcelain)" ]]; then
    echo "✗ $dir has local changes; leaving it at $(git -C "$dir" rev-parse --short HEAD)" >&2
    return 1
  fi
}

# Clone owner/repo into dir over HTTPS, or fetch rev into it.
fetch() {
  local repo=$1 dir=$2 rev=$3

  if [[ ! -e $dir ]]; then
    echo "› cloning $repo"
    (git_https_env "$repo" && git clone --quiet "https://github.com/$repo" "$dir")
  elif ! git -C "$dir" cat-file -e "$rev^{commit}" 2>/dev/null; then
    (git_https_env "$repo" && git -C "$dir" fetch --quiet origin "$rev")
  fi
}

checkout() {
  local repo=$1 dir=$2 rev=$3

  [[ "$(git -C "$dir" rev-parse HEAD)" == "$rev" ]] && return 0
  echo "› checking out $repo at ${rev:0:12}"
  git -C "$dir" -c advice.detachedHead=false checkout --quiet --detach "$rev"
}

mkdir -p "$root"

# ah links jjack, so neither moves unless both can, and the pair stays one that
# was pinned together.
repos=(david-crespo/jjack "$root/jjack" "$jjack_rev" david-crespo/ah "$root/ah" "$ah_rev")
for step in movable fetch checkout; do
  for repo dir rev in "${repos[@]}"; do
    "$step" "$repo" "$dir" "$rev" || {
      echo "✗ ah is not at its pinned commit; leaving its install as it is" >&2
      exit 0
    }
  done
done

# npm ci clears node_modules, stamp included, so a failed install retries on
# the next run. ah runs from source, so it needs its dev dependencies.
want="$ah_rev $jjack_rev"
if [[ "$(cat "$stamp" 2>/dev/null)" != "$want" ]]; then
  echo "› npm ci in $root/ah"
  if ! (cd "$root/ah" && npm ci --include=dev --no-audit --no-fund --loglevel=error </dev/null); then
    echo "✗ npm ci failed in $root/ah" >&2
    exit 0
  fi
  print -r -- "$want" >"$stamp"
  echo "› a running ah server keeps its old code until \`ah server restart\`"
fi

link="$bin_dir/ah"
if [[ -e $link && ! -L $link ]]; then
  echo "✗ $link is not a link; leaving it alone" >&2
else
  mkdir -p "$bin_dir"
  ln -sfn "$root/ah/ah.ts" "$link"
fi
