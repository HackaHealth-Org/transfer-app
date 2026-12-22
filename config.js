// Settings for the HackaHealth file handover app.
// Nothing in this file is secret: the OAuth client ID is public by design.
// Pick a run with ?run=<name> in the URL. Add ?dry=1 to only list, never change.
// The owner email can add ?n=<number of items we expect>, so the page can warn if it finds far fewer.

// The folders that move into the shared drive (guide Step 7), checked with GAM on 2026-12-21.
// Readme, the folder-organisation sheet, the planning doc and the guide PDF are owned by
// association.geneva@ already, so they need no handover.
const MOVING_FOLDERS = [
  "1ZsP8nS0CyqfyINcN_ujHQKPMPCCDN-47", // HackaHealth Drive / HackaHealth association
  "1NtXQSiUzVSbYM4JGmK_C1JMr7q6Mal63", // HackaHealth Drive / Resources
  "1JsPy9iqYrkusfuDO6ioOvpwuELrRToIX", // HackaHealth projects / Go!
  "1QhJESMyzFii5A613KOLWEn1aWNDM1pnX", // HackaHealth projects / Education
  "1fBi_3HiJcPqxAT2F8TQYlCIwnFP-mFjb", // HackaHealth projects / Collaborations, Partnerships
  "1pddLz1BP8it09sf7FGDcYAmcU75GZscp", // Hackathons / Hackathon example folder
];

// Project folders inside MOVING_FOLDERS. Many owners can open only their own project folder,
// not the root above it, so the scan also starts here.
const EXTRA_START_IDS = [
  "1ywm4eNxAMtuOrLwtBLDnY2CiwOttkX3s",
  "1DcoC5i8Xk-dPsASDUJyYE0fcQaFAQGKV",
  "1H0pfOGE4y7vUEvoG9bc_PkqG1LeM4mbi",
  "16VTBqIn1SqzLXP99tjOAukGjnCdr02FV",
  "1SUZfPcKiBYzwBYns1z61qIR_GAdTfoXU",
  "1brmqG3SEVS2AAaqkCtmbGF2donzGQMt2",
  "10c6zr5mKCbni9aKpbO2fpDFNBZz2AoWM",
  "1msZ9z-X7bQiFYds-zS142Zv-878AMaMD",
  "15p4BEpTJOQMvK5WtdGoI7sItKX2y6cc0",
  "1uvcJAV2QDOUqHl90d5QFkmgvcpUaBTsL",
  "1A8HAQbqUa81CkguZB1DGE1xgpRHduvyq",
  "10EEVIKi4f2fvkgk0BkdWVzJaGXfdpqVb",
];

// Items whose owner can't open the folder above them, so the app can't check that folder.
// On 2026-12-22, transfer@ was confirmed as Editor on the folder above each of them.
// The scan starts at each of them, and the app skips the folder check for these items only.
const CHECKED_ITEM_IDS = [
  "1cu_KCiICpLqqW78l78eElNP2a1zv2jhg",
  "1AHaCQLCAPk1olXn8c4xIBXkgBig-gqWI",
  "1Tgm8TW64qhk7FdKPl_ZH0dWWUsOa0FBr",
  "1KKRGTsR7PVvHaMeg622UbX859zfCYWjv",
  "1KfpseOxkwBSaDVVThnU9w7ApH2UIq2MD",
  "1vLUttpvwUrd91z8pB1qxjYSYAuuiAVPF",
  "1vLmFgKvMW3l6nHYmSQAWjSrBGcb3sytE",
  "1Afb7sXucO7aDgn026dS9mtqoYIKAfkVx422wCfMwQs0",
  "14HferVvbWpcbHoenPjRQQmUCk_9UIwV2_TjjO3-HR9Y", // owner can only view the folder, so the app can't read its sharing
];

window.HH_CONFIG = {
  // OAuth client of the Google Cloud project "HackaHealth Transfer" (type Web).
  CLIENT_ID: "376655332347-l3h79ajqg59q81sgq8bevfu94cdum6bm.apps.googleusercontent.com",

  // Public page that explains the handover ("Is this legit?").
  INFO_URL: "https://www.hackahealth.ch/file-handover",
  CONTACT: "go@hackahealth.ch",

  DEFAULT_RUN: "live",

  RUNS: {
    // Local testing on http://localhost:8080. Always a dry run.
    local: {
      LABEL: "Local test",
      TARGET: "transfer@hackahealth.ch", // has folder access already; dry run never changes anything
      ROOT_FOLDER_IDS: MOVING_FOLDERS,
      EXTRA_START_IDS,
      CHECKED_ITEM_IDS,
      MAX_ITEMS: 10,
      DRY_RUN: true,
    },
    // Test 2: all of Tobias's files in the moving folders, to transfer-test2@.
    test2: {
      LABEL: "Test 2",
      TARGET: "transfer-test2@hackahealth.ch",
      ROOT_FOLDER_IDS: MOVING_FOLDERS,
      MAX_ITEMS: 0, // 0 = no cap
      DRY_RUN: false,
    },
    // Rollout to all owners, to the real transfer@.
    live: {
      LABEL: "",
      TARGET: "transfer@hackahealth.ch",
      ROOT_FOLDER_IDS: MOVING_FOLDERS,
      EXTRA_START_IDS,
      CHECKED_ITEM_IDS,
      MAX_ITEMS: 0,
      DRY_RUN: false,
    },
  },
};
