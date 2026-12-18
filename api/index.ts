import { createAppServer } from '../server/src/app.js';

const { server } = createAppServer({ serveStatic: false });

export default server;
