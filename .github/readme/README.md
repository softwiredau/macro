# README image assets

## Header

`logo.png` centers the supplied Frame 10 full lockup above a compact native
README title. The white logo is downscaled to 480 pixels wide on a dark backing;
the 512×70 asset displays at 256×35. A regular-weight paragraph avoids heading margins
and GitHub’s horizontal divider.

`header.png` and the nine images in `framed/` are made the same way, by the Macro video pipeline
(`edit-pipeline/v2/projects/readme-shots`): each is a still from a scripted set that runs the real web app
with invented data and teammates' first names, never real customer content.

- **One scale for all ten.** Every set is filmed in a 1280×762 CSS window at 3× pixel density. The 42 px tab
  strip is cut, leaving 1280×720 (16:9), and the 3840×2160 still is scaled to 2400×1350 with lanczos.
  Text, icons and the rail are the same size in every image.
- **One frame for all ten.** The app fills the image edge to edge: 32-pixel corner radius, a one-pixel
  hairline edge at 13% white, transparent outside. No background picture and no corner labels: all data is
  made up.
- **Clean stills.** The Downloads button and scrollbars are hidden while filming. No menus, hovers or
  half-typed text.
- **Header:** a bug report in `#eng` handed to a coding agent, beside the pull request it opened.
- **Calls:** the recording is a real clip of Jacob from the team, so the call shows a person on camera.

To redo one: `./shoot.sh <set>` films its candidate moments (`shots.json`), pick one as `use`, then
`./frame-all.sh`.

## Star history

`star-history.py` embeds a GitHub stargazer timestamp snapshot through
November 4, 2026 (6,144 stars). It counts current stargazers, so removed stars
are absent from the historical totals.

Refresh the source timestamps with:

```sh
gh api --paginate -H 'Accept: application/vnd.github.star+json' \
  'repos/macro-inc/macro/stargazers?per_page=100' --jq '.[].starred_at'
```

Update `SERIES`, its snapshot comment, the axis bounds and month labels as
needed, and the root README's image description. From the repository root,
run `python3 .github/readme/star-history.py` to regenerate both SVG themes.
