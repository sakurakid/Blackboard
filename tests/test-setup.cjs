// Fixture repos compare exact bytes and make local commits. Keep the developer's
// line endings, commit identity, signatures and hooks out of these tests.
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_CONFIG_GLOBAL = require('node:path').join(__dirname, 'gitconfig')
