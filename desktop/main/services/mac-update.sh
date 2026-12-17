#!/bin/sh
# Detached helper. All paths are positional arguments or fixed names in the private staging directory.
set -u
work=$PWD
case "$work" in */runtime/updates/.app-update-??????) ;; *) exit 1 ;; esac
pid=$1
target=$2
old_id=$3
new_id=$4
pending=$5
case "$target" in /Applications/TunnelDeck.app|"$HOME"/Applications/TunnelDeck.app) ;; *) exit 1 ;; esac
case "$pid" in ""|*[!0-9]*) exit 1 ;; esac

matches() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ "$(/usr/bin/stat -f '%d:%i' "$1")" = "$2" ]
}

move_bundle() {
  matches "$1" "$3" && [ ! -e "$2" ] && [ ! -L "$2" ] &&
    /bin/mv -hn "$1" "$2" && matches "$2" "$3"
}

clean_stage() {
  if matches ./TunnelDeck.app "$new_id"; then /bin/rm -rf ./TunnelDeck.app; fi
  /bin/rm -f ./install.sh
  cd .. && /bin/rmdir "$work"
}

awaiting_launch() {
  [ -f "$pending" ] && matches "$target" "$new_id" && matches ./previous.app "$old_id"
}

app_stopped() {
  /usr/bin/pgrep -x TunnelDeck >/dev/null 2>&1
  [ "$?" -eq 1 ]
}

confirm_first_launch() {
  # An ad-hoc signature is a hint to explain the upcoming system prompt.
  # LaunchServices still decides whether opening the installed app is allowed.
  if LC_ALL=C /usr/bin/codesign -dv "$target" 2>&1 | /usr/bin/grep -Fxq 'Signature=adhoc'; then
    choice=$(/usr/bin/osascript -e 'button returned of (display dialog "macOS may say it can’t verify TunnelDeck. If you see that message, click Done to keep the app. Move to Trash removes it.

After you click Done, TunnelDeck will offer to open Privacy & Security. Choose Open Anyway only if you trust this update." with title "Before you open TunnelDeck" buttons {"Restore Previous Version", "Open TunnelDeck"} default button "Open TunnelDeck" with icon note)') || return 1
    [ "$choice" = "Open TunnelDeck" ] || return 1
    # The user may have opened or replaced the app while the dialog was up.
    awaiting_launch && app_stopped || return 1
    /usr/bin/codesign --verify --deep --strict "$target" || return 1
  fi
  awaiting_launch
}

needs_approval() {
  awaiting_launch && app_stopped || return 1
  /usr/sbin/spctl --assess --type execute "$target"
  # A delayed startup or an assessment error is not a policy denial.
  [ "$?" -eq 3 ] || return 1
  /usr/bin/codesign --verify --deep --strict "$target" || return 1
  awaiting_launch && app_stopped
}

ask_about_update() {
  /usr/bin/osascript -e 'button returned of (display dialog "If Apple could not verify TunnelDeck and you trust this update, open Privacy & Security and choose Open Anyway next to TunnelDeck.

For any other warning, restore the previous version and contact IT." with title "TunnelDeck could not open" buttons {"Restore Previous Version", "Open Privacy & Security"} default button "Open Privacy & Security" with icon caution)'
}

launch_update() {
  confirm_first_launch || return 1
  # open can return while Gatekeeper still holds the launch process. Wait
  # for its exit or a window acknowledgement, with no user-facing deadline.
  /usr/bin/open "$target"
  settings_requested=false
  while awaiting_launch; do
    if [ "$settings_requested" = false ] && app_stopped; then
      if needs_approval; then
        # Wait for the dialog to close before opening Settings so the system
        # approval stays in front. Nothing here grants permission for the user.
        choice=$(ask_about_update) || break
        awaiting_launch || break
        if app_stopped; then
          [ "$choice" = "Open Privacy & Security" ] || break
          /usr/bin/open 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security' ||
            /usr/bin/open 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension' || break
          settings_requested=true
        fi
      elif app_stopped; then
        break
      fi
    fi
    awaiting_launch || break
    /bin/sleep 1
  done
}

# Do not kill a slow-to-quit desktop process or touch its live proxy.
count=0
while kill -0 "$pid" 2>/dev/null; do
  count=$((count + 1))
  if [ "$count" -ge 240 ]; then clean_stage; exit 1; fi
  /bin/sleep 0.25
done

if ! matches "$target" "$old_id" || ! matches ./TunnelDeck.app "$new_id" || [ ! -f "$pending" ]; then
  clean_stage
  exit 1
fi
if ! move_bundle "$target" ./previous.app "$old_id"; then
  if matches "$target" "$old_id"; then /usr/bin/open "$target"; fi
  clean_stage
  exit 1
fi

if move_bundle ./TunnelDeck.app "$target" "$new_id"; then
  launch_update
  if [ ! -e "$pending" ] && matches "$target" "$new_id" && matches ./previous.app "$old_id"; then
    /bin/rm -rf ./previous.app
    clean_stage
    exit 0
  fi
  # macOS may have removed the rejected bundle even when open returned success.
  # Only move our own stopped replacement. An empty destination can be restored directly.
  if matches "$target" "$new_id"; then
    app_stopped && awaiting_launch || exit 1
    move_bundle "$target" ./TunnelDeck.app "$new_id" || exit 1
  fi
fi
move_bundle ./previous.app "$target" "$old_id" || exit 1
/usr/bin/open "$target"
clean_stage
exit 1
