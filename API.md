# API v1

A página do celular usa esta API, e os aplicativos para Android e iPhone podem usar a mesma. Base: `http://IP:8730` (se a porta estiver ocupada, até 8739). Erros vêm como `{ "error": "mensagem" }`.

O servidor recusa pedidos com `Origin` de outros sites e só atende por IP, `localhost` ou nomes `.local`.

## Conectar
O QR Code contém `http://IP:PORTA/#c=CHAVE`. O aplicativo lê o endereço e a chave e chama:

`POST /api/v1/pair` com `{ "code": "CHAVE ou 6 números", "deviceName": "Pixel 9" }`
→ `201 { "token", "deviceId", "name" }`

Guarde o token no Keychain ou no Keystore e envie nas demais chamadas: `Authorization: Bearer TOKEN`. Ele vale até o aparelho ser removido; depois disso a resposta é `401`.

`GET /api/v1/info` não exige token → `{ "app": "transferir-arquivos", "api": 1 }`

`DELETE /api/v1/session` desconecta o próprio aparelho.

## Baixar do PC
`GET /api/v1/files` → `{ "files": [{ "id", "name", "size", "inline", "url" }] }`

`url` já é assinada, dispensa o cabeçalho e vale até o servidor desligar. Aceita `Range`, para retomar downloads. Com `&inline=1`, tipos seguros (`inline: true`) abrem em vez de baixar.

## Enviar para o PC
1. `POST /api/v1/uploads` com `{ "name", "size" }` → `201 { "id", "offset", "size", "done", "name" }`
2. `PUT /api/v1/uploads/ID?offset=N` com os bytes a partir de `N`, em partes de qualquer tamanho. Repita até `done: true`. O `name` final pode mudar se já existir um arquivo com o mesmo nome.
3. Se a conexão cair, `GET /api/v1/uploads/ID` informa o `offset` para continuar. Um `409` traz a mesma informação.

`DELETE /api/v1/uploads/ID` cancela. Envios parados por 10 minutos são descartados. `507` significa disco cheio.

## Cuidados nos aplicativos
- **iPhone**: o `Info.plist` precisa de `NSLocalNetworkUsageDescription` e de `NSAllowsLocalNetworking` em `NSAppTransportSecurity`.
- **Android**: HTTP sem criptografia precisa ser liberado em `networkSecurityConfig`.

As rotas `/admin/*` são só do painel: exigem a chave da sessão e funcionam apenas a partir do próprio PC.
