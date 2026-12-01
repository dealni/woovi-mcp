#!/usr/bin/env bash
# Linux/systemd. O diretório de release já deve estar preparado e pertencer a root.
set -euo pipefail
if [[ $# != 3 || ! $1 =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ || ! $3 =~ ^[0-9]{1,5}$ ]]; then
  echo 'Uso: activate.sh VERSAO https://DOMINIO/mcp PORTA' >&2
  exit 2
fi
[[ $(id -u) == 0 && -n ${WOOVI_DEPLOY_HOST:-} && $(hostname -s) == "$WOOVI_DEPLOY_HOST" ]] || { echo 'Configure WOOVI_DEPLOY_HOST com o hostname curto esperado e execute como root nessa VPS.' >&2; exit 1; }
base=/opt/woovi-mcp
candidate="releases/$1"
unit=woovi-mcp.service
current="$base/current"
previous=''
exec 9>"$base/.activate.lock"
flock -n 9 || { echo 'Outra troca de versão está em andamento.' >&2; exit 1; }
[[ -f "$base/$candidate/dist/index.js" && -d "$base/$candidate/node_modules" && -f "$base/$candidate/infra/smoke.mjs" ]]
if [[ -L "$current" ]]; then
  previous=$(readlink "$current")
  [[ $previous =~ ^releases/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ && -d "$base/$previous" ]] || { echo 'Destino atual inesperado.' >&2; exit 1; }
elif [[ -e "$current" ]]; then
  echo 'O caminho current já existe e precisa ser um link de release.' >&2
  exit 1
fi
stage=$(mktemp -d "$base/.switch.XXXXXXXX")
swapped=false
# Registrada abaixo como trap EXIT.
# shellcheck disable=SC2329
finish() {
  local status=$?
  trap - EXIT
  if [[ $status != 0 && $swapped == true ]]; then
    if [[ -n $previous ]]; then
      ln -s "$previous" "$stage/restore" && mv -Tf "$stage/restore" "$current" &&
        systemctl reset-failed "$unit" && systemctl restart "$unit" ||
        echo 'Falha ao restaurar o serviço. Confira o journal e o link current.' >&2
    else
      systemctl stop "$unit"
      [[ $(readlink "$current") != "$candidate" ]] || unlink "$current"
    fi
  fi
  rmdir "$stage" || true
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ln -s "$candidate" "$stage/next"
mv -Tf "$stage/next" "$current"
swapped=true
systemctl restart "$unit"
for _ in {1..12}; do
  if /usr/bin/node "$current/infra/smoke.mjs" "$2" "$3" && systemctl is-active --quiet "$unit"; then
    echo "Release $1 ativa. Anterior: ${previous:-primeira instalação}."
    exit 0
  fi
  sleep 1
done
echo 'A nova versão falhou na verificação local.' >&2
exit 1
