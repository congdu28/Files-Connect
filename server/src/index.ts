import { createAppServer } from './app.js';
import { getLanAddresses } from './network.js';

const rawPort = Number(process.env.PORT ?? 3000);
const PORT = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;
const HOST = process.env.HOST ?? '0.0.0.0';

const { server, hasClientDist } = createAppServer({ serveStatic: true, port: PORT });

server.listen(PORT, HOST, () => {
  const lanAddresses = getLanAddresses();
  const primaryLanIp = lanAddresses[0]?.address;

  console.log('\n========================================');
  console.log('  Files Connect Server is running!');
  console.log('========================================');
  console.log(`  Local : http://localhost:${PORT}`);
  if (primaryLanIp) {
    console.log(`  LAN   : http://${primaryLanIp}:${PORT}`);
  }
  if (lanAddresses.length > 1) {
    console.log('  Other interfaces:');
    for (const addr of lanAddresses.slice(1)) {
      console.log(`    - http://${addr.address}:${PORT} (${addr.interfaceName})`);
    }
  }
  console.log(
    `  Static UI : ${hasClientDist ? 'serving client/dist' : 'API/WS only (run Vite dev server for UI)'}`
  );
  console.log('========================================\n');
});
