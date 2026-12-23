-- Dialog contents (including release notes) are always data, never AppleScript source.
on run argv
    set operation to item 1 of argv
    set heading to item 2 of argv
    set detail to item 3 of argv
    if operation is "progress" then
        display notification detail with title heading
        return ""
    end if
    activate
    try
        if operation is "choose" then
            set choices to items 4 thru -1 of argv
            set picked to choose from list choices with title heading with prompt detail default items {item 1 of choices} OK button name "繼續" cancel button name "關閉"
            if picked is false then return ""
            return item 1 of picked
        else if operation is "notes" then
            set reply to display dialog detail with title heading default answer (item 4 of argv) buttons {"取消", "下一步"} default button 2 cancel button 1
            return "notes:" & text returned of reply
        else if operation is "confirm" then
            set actionButton to item 4 of argv
            set reply to display dialog detail with title heading buttons {"取消", actionButton} default button 1 cancel button 1 with icon caution
            if button returned of reply is actionButton then return "confirmed"
        else if operation is "result" then
            display dialog detail with title heading buttons {"返回選單"} default button 1
        end if
    on error number -128
        return ""
    end try
    return ""
end run
