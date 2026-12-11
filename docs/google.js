import { createDeskClient } from "./desk.js";
import { clientId, sheetsWritesEnabled } from "./settings.js";

const identityScript = "https://accounts.google.com/gsi/client";
const scope = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/" + (sheetsWritesEnabled ? "spreadsheets" : "spreadsheets.readonly");

function loadGoogleIdentity() {
  if (!clientId) return undefined;
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = identityScript;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

export function createGoogleDesk() {
  const loading = loadGoogleIdentity();
  let ready = false;
  loading?.then(() => { ready = true; }).catch(() => {});
  const getToken = () => new Promise((resolve, reject) => {
    if (!ready) {
      reject(new Error(clientId ? "Google sign-in is still loading. Refresh and try again." : "Google sign-in is awaiting setup."));
      return;
    }
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope, include_granted_scopes: false,
      callback: (response) => {
        if (response.access_token && window.google.accounts.oauth2.hasGrantedAllScopes(response, ...scope.split(" "))) {
          resolve(response.access_token);
        } else {
          reject(new Error("Google didn’t grant the requested access."));
        }
      },
      error_callback: () => reject(new Error("Google sign-in was interrupted. Try again.")),
    });
    client.requestAccessToken({ prompt: "select_account" });
  });
  const desk = createDeskClient(fetch, getToken, sheetsWritesEnabled);
  return {
    ...desk,
    setupMessage: clientId ? "" : "Google sign-in is awaiting setup. The call desk will open here once it’s connected.",
    signOut() {
      const token = desk.clear();
      if (token) window.google.accounts.oauth2.revoke(token, () => {});
    },
  };
}
