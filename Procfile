# Heroku release runs migrations before traffic shifts. ~Nas (probably)
release: DATABASE_URL_MIGRATE=$DATABASE_URL npm run migrate
web: npm start