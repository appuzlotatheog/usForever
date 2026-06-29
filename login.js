import crypto from 'crypto';
import http from 'http';
import { exec } from 'child_process';
import fs from 'fs';
import path from 'path';

// Generate PKCE (Proof Key for Code Exchange) parameters
const codeVerifier = crypto.randomBytes(32).toString('base64url');
const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
const state = crypto.randomBytes(16).toString('hex');

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"; // Official OpenAI Codex CLI Client ID
const REDIRECT_URI = "http://localhost:1455/auth/callback";

// Construct authorization URL
const authUrl = new URL("https://auth.openai.com/oauth/authorize");
authUrl.searchParams.set("response_type", "code");
authUrl.searchParams.set("client_id", CLIENT_ID);
authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authUrl.searchParams.set("scope", "openid profile email offline_access");
authUrl.searchParams.set("code_challenge", codeChallenge);
authUrl.searchParams.set("code_challenge_method", "S256");
authUrl.searchParams.set("state", state);
authUrl.searchParams.set("id_token_add_organizations", "true");
authUrl.searchParams.set("codex_cli_simplified_flow", "true");
authUrl.searchParams.set("originator", "codex_cli_rs");

console.log("Starting temporary OAuth login server on http://localhost:1455...");

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host}`);
  
  if (reqUrl.pathname === '/auth/callback') {
    const code = reqUrl.searchParams.get('code');
    const returnedState = reqUrl.searchParams.get('state');

    if (returnedState !== state) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Authentication error: State mismatch.');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<h1>Login Successful!</h1><p>You can close this tab and return to the terminal.</p>');
    
    server.close();

    console.log("Authorization code received. Exchanging with OpenAI token endpoint...");
    
    try {
      const tokenRes = await fetch("https://auth.openai.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: CLIENT_ID,
          code,
          code_verifier: codeVerifier,
          redirect_uri: REDIRECT_URI,
        })
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed: ${tokenRes.status} - ${await tokenRes.text()}`);
      }

      const json = await tokenRes.json();
      const accessToken = json.access_token;
      
      // Decode JWT access token to find the Account/Org ID
      const payloadPart = accessToken.split('.')[1];
      const payload = JSON.parse(Buffer.from(payloadPart, 'base64').toString('utf-8'));
      
      // Extract profile organization ID or ChatGPT account ID claim
      const accountId = payload['https://api.openai.com/auth']?.chatgpt_account_id || 
                        payload['https://api.openai.com/profile']?.org_id || 
                        payload['org_id'] || 
                        'your_org_id_here';

      console.log("\n================ LOGIN SUCCESSFUL ================");
      console.log("Extracted access token and account ID successfully.");
      console.log(`CHATGPT_ACCOUNT_ID=${accountId}`);
      console.log("==================================================\n");

      // Auto-update or create .env file
      try {
        const envPath = path.resolve('.env');
        const examplePath = path.resolve('.env.example');
        let envContent = '';

        if (fs.existsSync(envPath)) {
          envContent = fs.readFileSync(envPath, 'utf8');
        } else if (fs.existsSync(examplePath)) {
          console.log("No .env file found. Creating it from .env.example...");
          envContent = fs.readFileSync(examplePath, 'utf8');
        }

        const updates = {
          'AI_PROVIDER': 'codex',
          'MODEL': 'gpt-5.1-codex',
          'CHATGPT_ACCESS_TOKEN': accessToken,
          'CHATGPT_ACCOUNT_ID': accountId
        };

        for (const [key, val] of Object.entries(updates)) {
          const regex = new RegExp(`^#?\\s*${key}=.*$`, 'm');
          if (regex.test(envContent)) {
            envContent = envContent.replace(regex, `${key}=${val}`);
          } else {
            envContent += `\n${key}=${val}`;
          }
        }

        fs.writeFileSync(envPath, envContent, 'utf8');
        console.log(`Successfully updated/created your .env file with the credentials!\n`);
      } catch (err) {
        console.error("Failed to automatically update .env file:", err.message);
      }

    } catch (e) {
      console.error("Error exchanging code for tokens:", e);
    }
  }
});

server.listen(1455, () => {
  console.log(`Server listening. Open the following URL in your browser if it doesn't open automatically:\n\n${authUrl.toString()}\n`);
  
  // Open the browser
  const openCmd = process.platform === 'win32' ? 'start' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  exec(`${openCmd} "${authUrl.toString()}"`, (error) => {
    if (error) {
      console.log("Could not open browser automatically. Please click the link manually.");
    }
  });
});
