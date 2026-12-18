// Reads the Telegram token and webhook secret from SSM Parameter Store (free tier).
// Values are cached for the life of the Lambda container, so SSM is called once per cold start.
import { SSMClient, GetParametersCommand } from '@aws-sdk/client-ssm';

const ssm = new SSMClient({});
let cache;

export async function getSecrets() {
  if (cache) return cache;
  const names = [process.env.TOKEN_PARAM, process.env.SECRET_PARAM];
  const out = await ssm.send(new GetParametersCommand({ Names: names, WithDecryption: true }));
  if (out.InvalidParameters?.length) {
    throw new Error(`Missing SSM parameters: ${out.InvalidParameters.join(', ')}`);
  }
  const byName = Object.fromEntries(out.Parameters.map((p) => [p.Name, p.Value]));
  cache = { token: byName[names[0]], webhookSecret: byName[names[1]] };
  return cache;
}

// Any single SecureString parameter (e.g. the dashboard password), cached per container.
const single = new Map();
export async function getParam(name) {
  if (!single.has(name)) {
    const { GetParameterCommand } = await import('@aws-sdk/client-ssm');
    const out = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
    single.set(name, out.Parameter.Value);
  }
  return single.get(name);
}
