// Batocera lists boot settings separately from the service script's runtime status.
const serviceNamePattern = '^[A-Za-z_][A-Za-z0-9_]*$';
const serviceNameRegex = new RegExp(serviceNamePattern);

export function isBatoceraVncName(name: string): boolean {
  return serviceNameRegex.test(name) && /vnc/i.test(name);
}

export const BATOCERA_VNC_LIST = `batocera-services list all | awk -F';' '
  $1 ~ /${serviceNamePattern}/ && tolower($1) ~ /vnc/ && ($2 == "*" || $2 == "-") && !seen[$1]++ { print }
'`;

export const BATOCERA_VNC_STATUS = `
if command -v batocera-services >/dev/null 2>&1; then
  ${BATOCERA_VNC_LIST} | while IFS=';' read -r name boot; do
    if batocera-services status "$name" >/dev/null 2>&1; then
      active=active; substate=running
    else
      case "$?" in
        1|3) active=inactive; substate=dead ;;
        *) active=unknown; substate=unknown ;;
      esac
    fi
    if [ "$boot" = '*' ]; then startup=enabled; else startup=disabled; fi
    printf 'SERVICE\\tsystem\\t%s\\tloaded\\t%s\\t%s\\t%s\\tBatocera VNC service\\n' "$name" "$active" "$substate" "$startup"
  done
fi`;
