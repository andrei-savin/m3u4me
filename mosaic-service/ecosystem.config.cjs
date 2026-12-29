// Optional PM2 config for running the m3u4me-mosaic companion alongside a manual PM2 install.
// Kept separate from the main ecosystem.config.cjs so existing PM2 setups stay untouched.
//
// Usage (from the m3u4me folder, after installing ffmpeg):
//   pm2 start mosaic-service/ecosystem.config.cjs
//   pm2 save
//
// By default m3u4me-mosaic picks 127.0.0.1:8085, or automatically steps to the next free port
// if 8085 is already taken (writing its address to data/mosaic-endpoint.json for m3u4me to
// auto-detect). Uncomment MOSAIC_PORT below only if you want to pin a specific port.
module.exports = {
  apps: [
    {
      name: "m3u4me-mosaic",
      script: "node",
      args: "mosaic-service/server.ts",
      env: {
        NODE_ENV: "production",
        MOSAIC_HOST: "127.0.0.1",
        // MOSAIC_PORT: 8085,
        // MOSAIC_SECRET: "",
      },
    },
  ],
};
