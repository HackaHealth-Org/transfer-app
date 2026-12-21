// Settings for the HackaHealth file handover app.
// Nothing in this file is secret: the OAuth client ID is public by design.
// Pick a run with ?run=<name> in the URL. Add ?dry=1 to only list, never change.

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
      MAX_ITEMS: 0,
      DRY_RUN: false,
    },
  },
};
