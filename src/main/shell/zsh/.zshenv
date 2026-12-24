# 내 PC 터미널(맥·리눅스)의 zsh 가 처음 읽는 파일 (localterm.js). ZDOTDIR 을 바로 되돌려 나머지 설정은 사용자의 것을 읽는다.
if [[ -n $RM_ZDOTDIR ]]; then export ZDOTDIR=$RM_ZDOTDIR; else unset ZDOTDIR; fi
unset RM_ZDOTDIR
# 프롬프트를 띄울 때마다 지금 폴더를 알린다
__rm_cwd() { printf '\033]9;9;%s\007' "$PWD" }
typeset -ga precmd_functions
precmd_functions+=(__rm_cwd)
[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && . "${ZDOTDIR:-$HOME}/.zshenv"
