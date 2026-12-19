# Rahini Student Portal for Windows

A small desktop app (Electron) that opens the college's website,
`https://rahini-api.onrender.com/`, in its own window. It contains no data or
keys; everything is checked by the server exactly as for the phone app.

- Sign-in sessions are kept in the app's private storage as an HttpOnly cookie,
  so people stay signed in until they log out.
- Only the college's site opens inside the app; other links open in the browser.
- Exports and reports download through a normal Save dialog.
- If the server is asleep or the internet is down, a retry page is shown.

Build: GitHub Actions (`.github/workflows/windows-exe.yml`) on every change to
`desktop/`, or run it by hand from the Actions tab. Output: an installer and a
portable `.exe` in the release. Local test: `npm ci && npm start`
(`RAHINI_URL=http://localhost:4000/` to use a local server).

The .exe is not code-signed (that needs a paid certificate), so Windows
SmartScreen shows "Windows protected your PC" the first time: choose
More info > Run anyway.
