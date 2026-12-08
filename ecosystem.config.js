module.exports = {
  apps: [
    {
      name: 'kakudraft',
      script: 'server.js',
      cwd: '/root/KakuDraft',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      max_restarts: 10,
      min_uptime: '10s',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        SESSION_SECRET: 'change-this-to-a-long-random-secret',
        ADMIN_USERNAME: 'admin',
        DATABASE_FILE: './data/kakudraft.sqlite',
        PUBLIC_BASE_URL: 'http://localhost:3000',
        OAUTH_ENABLED: 'false'
      },
      error_file: './logs/err.log',
      out_file: './logs/out.log',
      log_file: './logs/combined.log',
      time: true
    }
  ]
};
