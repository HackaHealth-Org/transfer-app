# HackaHealth file handover

A single static page at `https://transfer.hackahealth.ch`. People who own files in the HackaHealth Google Drive folders use it to hand ownership over to the association in one click.

It runs only in the browser and calls the Google Drive API v3 directly. There's no server, and nothing is stored except a list of finished item IDs in the browser's `localStorage`, so a closed tab can resume.

## How it works
1. The owner signs in with Google (Google Identity Services, scope `drive`).
2. The page walks down the folders in `ROOT_FOLDER_IDS` and lists the items the owner owns. Then it walks down from `EXTRA_START_IDS` and `CHECKED_ITEM_IDS`, because many owners can open only their own project folder, not the root above it. Items it has already seen are skipped, so nothing is listed twice.
3. For each item, it checks that the target account can edit the item's folder. If the target can't, the item is skipped. Otherwise, Google would move the file out of its folder and leave only a shortcut behind. Items in `CHECKED_ITEM_IDS` skip this check, because their folder was checked by hand.
4. After one click, the page gives the target Editor access where needed and sets `pendingOwner=true`.
5. With `?mode=accept`, signed in as the target account, the page accepts every pending request in those folders (`role=owner`, `transferOwnership=true`).

## Settings (`config.js`)
| Setting | Meaning |
|---|---|
| `CLIENT_ID` | OAuth client ID of the Google Cloud project "HackaHealth Transfer". Public. |
| `RUNS.<name>.TARGET` | Account that receives ownership |
| `RUNS.<name>.ROOT_FOLDER_IDS` | Only items below these folders are ever touched |
| `RUNS.<name>.EXTRA_START_IDS` | Project folders inside the roots. The scan also starts here, for owners who can't open the roots. Optional. |
| `RUNS.<name>.CHECKED_ITEM_IDS` | Items inside the roots whose owner can't open the folder above them. The scan also starts here, and the folder check is skipped for these items only. Add an ID only after you've checked that `TARGET` can edit the folder above it. Optional. |
| `RUNS.<name>.MAX_ITEMS` | Cap per run, `0` = no cap |
| `RUNS.<name>.DRY_RUN` | List only, never change |

URL parameters:
- `?run=local|test2|live` picks the run. The default is `live`; on `localhost` it's `local`.
- `?dry=1` forces a dry run.
- `?mode=accept` switches to accept mode.
- `?n=<count>` is the number of items we expect the owner to have, from the owner email. If the page finds less than half of that, it asks the owner to get in touch. When it finds nothing, it always shows the signed-in address, in case the owner used another Google account.

## Run locally
```sh
python3 -m http.server 8080
```
Open `http://localhost:8080`. The OAuth client must list `http://localhost:8080` as an allowed JavaScript origin, and the account must be a test user of the consent screen.

## Hosting
GitHub Pages from `main`, custom domain `transfer.hackahealth.ch` (file `CNAME`). DNS: a `CNAME` record `transfer` → `hackahealth-org.github.io` at GoDaddy.
