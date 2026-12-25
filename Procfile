# Heroku release runs migrations before traffic shifts. ~Nas (probably)
release: NODE_TLS_REJECT_UNAUTHORIZED=0 DATABASE_URL_MIGRATE=$DATABASE_URL npm run migrate
web: npm start