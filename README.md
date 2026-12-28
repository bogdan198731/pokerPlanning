# Planning poker

Real-time planning poker for several teams on one server.

- **Teams:** each team gets its own private link. Teams never see each other's data.
- **Estimate:** votes stay hidden on the server until they are revealed. The app points out who voted far from the rest and, when votes are close, suggests the median card. A shared timer keeps discussions short. Anyone can open another story to read it without moving the team.
- **Export:** download the stories and their estimates as a CSV file, then clear them before the next session.
- **Decks:** Fibonacci, modified Fibonacci, powers of 2, T-shirt sizes, or your own.

## Run it on your computer

Needs Node.js 22 or newer.

    npm install
    npm start

Open http://localhost:3000. Run the tests with `npm test`.

## Put it online

The app is one Node.js process that needs:

1. **A persistent disk.** Teams are saved as JSON files in `DATA_DIR`. Without a persistent disk, a redeploy erases them.
2. **HTTPS and WebSocket support** from the host or reverse proxy.
3. **Exactly one running instance.** Live rooms are held in memory, so do not scale to several copies.

### Render

[render.yaml](render.yaml) describes the whole setup: one web service with a 1 GB disk, in Frankfurt. Expect about $7.25 a month (prices checked December 2026: $7 for the service, $0.25 for the disk).

1. Check the `region` in `render.yaml`. It can't be changed after the service is created.
2. Push this folder to a GitHub, GitLab or Bitbucket repository. It can be private.
3. Create an account at https://render.com and add a payment method.
4. Choose **New > Blueprint**, connect the repository, review the plan and click **Deploy Blueprint**.
5. When it is live, open the `onrender.com` address Render shows, create a team and send its link.

Every push to the connected branch deploys again. The app is offline for a few seconds each time, and open boards reconnect by themselves and offer to reload the page, so avoid pushing during a planning session. Render snapshots the disk daily and keeps snapshots for seven days.

### Docker

    docker build -t planning-poker .
    docker run -d --restart unless-stopped -p 3000:3000 -v poker-data:/data planning-poker

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where teams are saved. Back this folder up. |
| `CLIENT_IP_HEADER` | none | Behind a reverse proxy, the header holding the visitor's address, such as `x-forwarded-for`. Without it, everyone shares one limit of 30 new teams an hour. Only name a header your proxy sets itself |

## Who can do what

There are no accounts. Anyone with a team's link can vote, reveal and edit that team's board, and anyone who can open the site can create a team. To limit it to your company, put it behind your VPN or a sign-in proxy.

To delete a team, make sure nobody has its board open, then remove its file from `DATA_DIR`. The file name is the last part of the team's link, plus `.json`. The server can keep running; on Render, use the service's **Shell** page.

## Code

- `server.js`: web server and live connections
- `lib/team.js`: every rule about voting and stories
- `lib/store.js`: saving to disk
- `public/`: the interface, plain JavaScript with no build step
