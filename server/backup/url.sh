# Tidies a pasted connection string: drops spaces and quotes, and encodes
# the characters in the password (@ / # ? % ...) that would break the line.
clean_url() {
  local url start user pass rest out='' c i
  url=$(tr -d "[:space:]\"'" <<<"$1")
  # The password runs from the first ":" to the last "@".
  if [[ $url =~ ^(postgres(ql)?://)([^:@/]+):(.*)@([^@]+)$ ]]; then
    start=${BASH_REMATCH[1]} user=${BASH_REMATCH[3]} pass=${BASH_REMATCH[4]} rest=${BASH_REMATCH[5]}
    for ((i = 0; i < ${#pass}; i++)); do
      c=${pass:i:1}
      case $c in
        [a-zA-Z0-9._~-]) out+=$c ;;
        # Already encoded, e.g. %40: leave it.
        %) [[ ${pass:i+1:2} =~ ^[0-9a-fA-F]{2}$ ]] && out+=% || out+=%25 ;;
        *) out+=$(printf %s "$c" | od -An -v -tx1 | tr -d '\n' | tr ' ' %) ;;
      esac
    done
    url=$start$user:$out@$rest
  fi
  printf %s "$url"
}
