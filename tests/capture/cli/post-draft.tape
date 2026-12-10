# Draft a post from the terminal and find it again.
Source tests/capture/cli/settings.tape

Hide
Type "export PS1='\[\e[38;5;209m\]❯ \[\e[0m\]' && clear"
Enter
Show

Sleep 600ms
Type "openpost workspace list"
Sleep 300ms
Enter
Sleep 1.6s

Type `openpost post create --content "Theme Studio is live."`
Sleep 400ms
Enter
Sleep 2s

Type "openpost post list"
Sleep 300ms
Enter
Sleep 3s
