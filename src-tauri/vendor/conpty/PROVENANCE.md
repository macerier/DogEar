# Vendored ConPTY (x64)

Both files must sit in the same folder as the application exe: `portable-pty` loads `conpty.dll`
from there, and `conpty.dll` starts the `OpenConsole.exe` next to it.

Source: npm package `node-pty` 1.1.0 (https://registry.npmjs.org/node-pty/-/node-pty-1.1.0.tgz),
folder `third_party/conpty/1.23.251008001/win10-x64`. The files are unmodified.
`LICENSE.node-pty` is that package's license file; `LICENSE` is the MIT license of
microsoft/terminal (https://github.com/microsoft/terminal/blob/main/LICENSE), which the package
folder does not include.

Version of both files: 1.23.251008001.

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `conpty.dll` | 109600 | `7C7430632052FF703540B68371EC43821820AA1335D8E11DFBCD9FF00E9DAAED` | Valid, Microsoft Corporation |
| `OpenConsole.exe` | 1148448 | `D1FE7FAA62F9E955E2AC2371F95D7E5513DF4D496255097158F979C94782C5FC` | Valid, Microsoft Corporation |

Signer subject: `CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US`.

Check again with `Get-FileHash` and `Get-AuthenticodeSignature`.
