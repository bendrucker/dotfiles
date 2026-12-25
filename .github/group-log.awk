# Folds the "[task] " labels mise puts on scripts/install's lines into log
# groups, and lifts its "[task] ERROR" line out of them as an annotation.
function leave() {
  if (group != "") print "::endgroup::"
  group = ""
}
{
  plain = $0
  gsub(/\033\[[0-9;]*m/, "", plain)
  if (match(plain, /^\[[A-Za-z][A-Za-z0-9_.:-]*\] /)) {
    name = substr(plain, 2, RLENGTH - 3)
    rest = substr(plain, RLENGTH + 1)
    if (rest ~ /^ERROR /) {
      leave()
      print "::error title=" name "::" rest
    } else {
      if (name != group) {
        leave()
        print "::group::" name
        group = name
      }
      sub(/^(\033\[[0-9;]*m)*\[[^]]*\](\033\[[0-9;]*m)* /, "")
      print
    }
  } else {
    leave()
    print
  }
  fflush()
}
END { leave() }
