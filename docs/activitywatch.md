# ActivityWatch setup

Talorys Desktop can read computer-activity events from [ActivityWatch](https://activitywatch.net/). ActivityWatch is a separate, free, open-source application. It records activity locally; Talorys does not bundle or install it.

## 1. Install and start ActivityWatch

1. Download the installer for your operating system from the [official ActivityWatch downloads page](https://activitywatch.net/downloads/).
2. Install it and launch ActivityWatch. On Windows, the normal desktop installation starts its tray application, local server and default window/AFK watchers.
3. Open [http://localhost:5600](http://localhost:5600). The ActivityWatch dashboard should load.
4. Leave ActivityWatch running while you use Talorys.

ActivityWatch's default window watcher records the active application/window, while its AFK watcher estimates whether you are away from the computer. For website URLs and more detailed browser activity, install the appropriate browser watcher/extension from ActivityWatch's documentation. Browser tracking is optional.

Official references: [Getting started](https://docs.activitywatch.net/en/latest/getting-started.html) · [Downloads](https://activitywatch.net/downloads/).

## 2. Enable collection in Talorys Desktop

1. Open **Talorys Desktop** (the Tauri desktop application, not a browser tab).
2. Open **Settings**.
3. Select the **Privacy** tab.
4. Find **ActivityWatch computer activity**.
5. Turn on **Collect and upload computer activity**.
6. Choose the retention period: 7, 30 or 90 days.

The setting is under **Settings → Privacy**, not Settings → General. It is disabled by default.

Talorys Desktop checks the local ActivityWatch service approximately every 45 seconds and uploads new events to the authenticated Talorys server. If ActivityWatch is not running or its local service cannot be reached, no new events are collected in that poll; Talorys retries later.

Closing the desktop window keeps Talorys running in the system tray, so
collection continues. The tray menu has **Open Talorys**, **Start at login** and
**Quit Talorys**.

## 3. Verify it is working

- Confirm ActivityWatch's dashboard loads at [http://localhost:5600](http://localhost:5600).
- Use the computer for a few minutes and confirm ActivityWatch shows window/AFK events.
- Keep ActivityWatch running, enable the Talorys setting, then return to **Settings → Privacy**.
- The ActivityWatch status line should eventually show stored event counts and a latest-event timestamp. New events may take a short while to appear because the desktop collector polls periodically.

If the ActivityWatch dashboard does not load, first start/restart ActivityWatch and check that another process is not occupying port 5600. Talorys connects only to the local loopback service; do not expose ActivityWatch's port to the public internet.

## 4. Privacy and data handling

ActivityWatch collection and upload are optional and disabled by default. When enabled, Talorys may receive application names, window titles, browser activity/URLs (if a browser watcher is installed), and idle/AFK signals.

- Disabling the Talorys switch stops future collection/upload on the next desktop polling cycle. It does not uninstall or stop ActivityWatch itself.
- Talorys retention controls apply to activity records stored by Talorys: 7, 30 or 90 days.
- **Delete Talorys activity history** deletes records stored by Talorys. It does not delete ActivityWatch's own local database.
- If AI categorization is configured, relevant activity details may also be sent to the AI provider selected for that capability. Review the AI provider settings and consent before enabling collection.
- ActivityWatch's local database remains on the computer and is governed by ActivityWatch's own storage and retention behaviour.

Use this feature only on a device and account where you are comfortable collecting this information. On shared computers, do not enable it unless every affected user has agreed.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No ActivityWatch setting visible | Make sure you are in **Talorys Desktop → Settings → Privacy**, not General or a browser-only Talorys session. |
| ActivityWatch dashboard does not open | Start ActivityWatch and retry `http://localhost:5600`. |
| Dashboard works but Talorys shows no events | Confirm you enabled collection in Talorys Desktop and keep the desktop app running (the tray is enough). Allow up to one polling interval (about 45 seconds). |
| Application activity appears but websites do not | Install and configure an ActivityWatch browser watcher/extension. |
| Activity stops appearing | Check that ActivityWatch is still running and that the Talorys consent switch remains enabled. |
