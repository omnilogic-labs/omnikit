#!/bin/bash
# Return a link's physical destination, including missing components left by an
# older installation. BSD realpath cannot fully resolve a dangling link.
set -e

link_path() {
  local file="$1" links="${2:-0}" parent leaf target
  if [ -e "$file" ]; then
    realpath "$file"
    return
  fi
  parent="$(dirname "$file")"
  leaf="$(basename "$file")"
  if [ -L "$file" ]; then
    [ "$links" -lt 40 ] || return 1
    target="$(readlink "$file")" || return 1
    case "$target" in /*) ;; *) target="$parent/$target" ;; esac
    link_path "$target" "$((links + 1))"
    return
  fi
  [ "$parent" != "$file" ] || return 1
  parent="$(link_path "$parent" "$links")" || return 1
  case "$leaf" in
    .) echo "$parent" ;;
    ..) dirname "$parent" ;;
    *) printf '%s/%s\n' "${parent%/}" "$leaf" ;;
  esac
}
