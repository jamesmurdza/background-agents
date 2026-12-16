# Error messages

Find the message you got and what to do about it.

## The agent stopped

When a run stops early, a message appears below the agent's last reply. The button in it is usually all you need.

:::media type="image" file="error-banner.png"
A run that reached the time limit.
:::

### The agent reached the 25-minute limit

Your work is saved. Click **Continue** and the agent picks up where it left off. For big tasks, ask for one part at a time.

### Agent process exited without completing (crashed or killed)

The agent crashed. One cause is running out of memory, since a sandbox has 3 GB. Click **Continue**. If it crashes again, ask for less at once, like running one test file instead of all of them.

### Agent startup timed out

The agent never started, so nothing changed. Click **Retry**.

### The last run stopped before it finished

We don't know why this run stopped. If it was a [job](#/jobs), open the run to see the reason. Otherwise, use the button in the banner or send your message again.

### Lost connection to the agent session

Only your browser disconnected. The agent may still be working. Click **Reload** to catch up.

### Continue, Retry or Reload?

- **Continue** finishes the task from where it stopped.
- **Retry** sends your last message again.
- **Reload** shows the latest output. It doesn't start the agent.

## Models and API keys

For headings that start with "…", look at the end of your message.

### … check the API key for this model in Settings

The model provider rejected your key. Replace it in **Settings → LLM Providers**.

### … switch to a free model or add credits / an API key

The account behind the API key is out of money. That's your account with the model provider, not your credits here. Top it up there, or pick another model.

### … check connectivity and retry

The sandbox couldn't reach the model. If you use a [custom endpoint](#/custom-endpoints), its URL has to work from the public internet, so `localhost` won't.

### Prompt is too long

The chat is longer than the model can read. Start a new one with less text or smaller files.

### Couldn't set up the secure key proxy for this sandbox

We keep your API key out of the sandbox. That protection didn't start, so we didn't run the agent. Click **Retry** in a few minutes.

## Git

### Push failed

Your commits are still in the sandbox, but not on GitHub.

- **Git authentication failed:** sign in with GitHub again. Force push won't help.
- **Anything else:** GitHub probably has commits the sandbox doesn't. **Force push** deletes those, so only use it if you don't need them.

## Not listed?

[Open an issue](https://github.com/jamesmurdza/background-agents/issues/new?template=bug_report.md) with the exact message. Issues are public, so leave out API keys and private code.
