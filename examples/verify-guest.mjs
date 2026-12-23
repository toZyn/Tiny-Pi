import TinyPi from 'tiny-pi';

const pi = new TinyPi();
const accepted = process.argv.find(arg => arg.startsWith('--accepted-consent='))?.split('=')[1];
let step = 'public catalog';
try {
  const models = await pi.listModels({ freeOnly: true });
  console.log(JSON.stringify({ step, freeModels: models.map(({ id }) => id) }));
  if (!accepted) {
    console.log('Guest registration skipped. Review the FreePi terms and privacy notice before passing --accepted-consent=<version>.');
  } else {
    step = 'guest registration';
    const guest = await pi.auth.guest({ consentVersion: accepted });
    console.log(JSON.stringify({ step, guest: guest.guest }));
    step = 'guest profile';
    console.log(JSON.stringify({ step, guest: (await pi.account.me()).guest }));
    step = 'guest streaming';
    const result = await pi.chat.streamText({ messages: [{ role: 'user', content: 'Reply with OK only.' }], max_tokens: 32, timeout: 45_000 });
    console.log(JSON.stringify({ step, reply: result.message.content, finishReason: result.finish_reason }));
    step = 'guest session reset';
    console.log(JSON.stringify({ step, result: await pi.resetSession() }));
  }
} catch (error) {
  console.error(JSON.stringify({ step, status: error.status, code: error.code, reason: error.reason, message: error.message }));
  process.exitCode = 1;
}
