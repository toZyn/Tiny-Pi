# Service Compatibility

Reference: Free Pi CLI 0.6.45 (`b55b294c5e8d557a7b731ed0d032725e9153c04d`). Tiny PI is a headless client, not a local agent or terminal renderer.

| Service | Tiny PI | Verification |
| --- | --- | --- |
| GitHub device login, profile and credit refill | Available | Live |
| Browser connect | Available | Not verified end to end live |
| Guest registration and lease reset | Available | Local fixture; live registration disabled |
| Model catalog | Available | Live: 36 models, 8 listed free at time of test |
| Streaming and persisted history | Available | Live: two turns each on Particle, DeepSeek V4.1 Flash and GLM 5.3 Flash |
| Web, documentation, image, vision, SVG, tweet, Stack, bot data and skill lookup | Callable | Interfaces implemented; not all exercised live |
| Sites listing, publishing, rollback, visitor reads and unpublishing | Callable | Configuration verified live; write operations not exercised live |
| Video quotes, jobs and file downloads | Callable | Availability verified live; paid operations not exercised live |
| Ads retrieval, impression reports and direct-click reports | Callable | Tested with fixtures, no fabricated live events |
| Gravity SDK signals and pixel lifecycle | Application-managed | No embedded Gravity SDK or pixel requests |
| Private TIMP transport and remote collaboration | Not implemented | Not covered by ordinary chat |

Tokens are held in memory unless the caller supplies an external credential store. Use isolated history directories per user. Do not write to the same history session from multiple processes. The application controls rendering, authorization prompts and tool execution. These results do not establish full production parity.
