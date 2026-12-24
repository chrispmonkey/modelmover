# Permissions in the desktop app

The desktop app opens on a setup page the first time: what your system may ask about, why, and a button for each thing that makes it ask. Everything on it is optional. **Skip for now** or **Continue to Model Mover** closes it; **Help → Permissions and Setup…** brings it back.

Only you can answer your system's questions. Model Mover can't answer them for you, or grant itself anything in advance.

## What may ask

| What | Why | macOS | Windows |
|---|---|---|---|
| Remembering a platform key | So you don't paste it again. Only when you tick **Remember** | Nothing, unless your Keychain is locked | Nothing |
| Notifications | A background copy ended, or an update is ready | Asks at the first notification | Nothing; turn them off in Settings |
| Phone remote (off until you turn it on) | A paired phone watches and controls copies over your Wi-Fi | Usually nothing; with the firewall on it may ask about incoming connections | Windows Defender Firewall asks. Private networks are enough |
| Records from an older command-line version | So models it already copied aren't copied again | Asks for Downloads, Desktop and Documents, one each, only if you press **Look in these folders** | Nothing: looked at automatically |
| A folder you choose, or storage on your local network | To copy from or to it | May ask when you first use it | Nothing |

The app never asks for your camera, microphone, location, contacts, screen recording or accessibility control, and doesn't add itself to your login items.

## "Model Mover wants to use … Model Mover Safe Storage"

Earlier builds of the desktop app could show this keychain question, when the item had been made by a differently signed copy of the app (one you built yourself, for instance). Newer versions don't use that item at all. If you still have it, you can delete **Model Mover Safe Storage** in Keychain Access. Leave the items named **Model Mover**: those are the keys you chose to remember.
