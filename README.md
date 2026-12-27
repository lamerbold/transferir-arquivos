# Transferir Arquivos na Rede Local

Aplicativo para Windows, macOS e Linux que transfere arquivos entre o PC e o iPhone ou Android. No celular basta o navegador. Os arquivos passam direto pela rede local, sem internet e sem nuvem.

## Aplicativo
Não precisa de navegador nem de Node.js no computador. Baixe o instalador do seu sistema na [página de versões](https://github.com/lamerbold/transferir-arquivos/releases/latest) e abra:

- **Windows**: `.exe`. Se o SmartScreen avisar, clique em **Mais informações** e **Executar assim mesmo**. Se o firewall perguntar, permita em **redes privadas**.
- **macOS**: `.dmg`. Se o sistema bloquear, libere em **Ajustes do Sistema > Privacidade e Segurança > Abrir Mesmo Assim**.
- **Linux**: `.AppImage`. Marque como executável nas propriedades do arquivo e abra. Algumas distribuições exigem o pacote `libfuse2`.

Os avisos aparecem porque o aplicativo não tem assinatura digital paga.

### Gerar os instaladores
Precisa do [Node.js](https://nodejs.org) 22.12 ou mais novo. Cada sistema gera o próprio instalador, em `dist/`:

```
npm install
npm run dist
```

Para gerar os três sem ter os três sistemas, faça um fork deste repositório e execute **Actions > Gerar aplicativos**. Para abrir sem empacotar, use `npm start`.

## Extensão do navegador (alternativa)
Faz o mesmo pelo Brave, Chrome ou Edge. Precisa do [Node.js](https://nodejs.org) 20 ou mais novo.

1. Instale o servidor, sem precisar de administrador:
   - **Windows**: extraia o ZIP e abra `instalar.cmd` com dois cliques.
   - **macOS e Linux**: extraia o ZIP, abra o Terminal, digite `sh ` (com espaço), arraste o arquivo `instalar.sh` para a janela e pressione Enter.
2. Abra `brave://extensions` (ou `chrome://extensions`) e ative o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta `extensao`.

Não apague a pasta depois de instalar. Se mudar de lugar ou atualizar os arquivos, instale o servidor de novo e recarregue a extensão. Para remover, use `desinstalar.cmd` no Windows ou `sh instalar.sh --remover` nos outros.

No Linux, navegadores instalados por Snap ou Flatpak podem não conseguir iniciar o servidor; use o pacote normal do navegador.

## Usar
1. Abra o aplicativo ou clique no ícone da extensão. O servidor liga sozinho.
2. Com o celular na mesma rede, aponte a câmera para o QR Code. Também dá para abrir o endereço no navegador e digitar o código de 6 números.
3. **Celular para PC**: toque em **Escolher fotos ou arquivos**. Tudo vai para `Transferidos`, dentro de Downloads; a pasta pode ser trocada no painel.
4. **PC para celular**: arraste os arquivos para o painel e toque em **Baixar** no celular.

- No aplicativo, fechar a janela desliga o servidor. Na extensão, ele continua ligado com o painel fechado (ícone com **ON**) e desliga em **Desligar**, ao fechar o navegador ou depois de 30 minutos sem uso.
- O celular fica autorizado para as próximas vezes, até ser removido em **Aparelhos**. Se o IP do PC mudar, leia o QR Code de novo.
- Se a rede cair durante um envio, ele tenta continuar de onde parou. Mantenha a página aberta e a tela do celular ligada.
- O aplicativo oferece os arquivos direto de onde estão, sem copiar. A extensão usa uma cópia temporária, apagada ao desligar.
- O iPhone pode converter fotos HEIC para JPG ao enviar. Isso é feito pelo próprio iOS.

## Se o celular não abrir a página
- Confira se os dois estão na mesma rede. Redes de convidados costumam isolar os aparelhos.
- No painel, troque a **Rede usada**, se houver mais de uma.
- Se o Firewall do Windows perguntar sobre o Node.js, permita em **redes privadas**. No macOS, permita as conexões e o acesso à rede local, se ele pedir. No Linux com firewall ativo, libere a porta TCP 8730.
- Desligue a VPN do PC e do celular.

## Segurança
- Só aparelhos que leram o QR Code ou digitaram o código têm acesso, e o código é bloqueado depois de 30 tentativas erradas.
- Outros sites abertos no navegador não conseguem usar o servidor.
- O celular vê apenas os arquivos adicionados no painel, nunca o restante do PC.
- A conexão é HTTP, **sem criptografia**: quem controla a rede pode ler o que passa. Use em redes de confiança, não em Wi-Fi público.

## Estrutura
- `app/`: aplicativo Electron.
- `extensao/`: extensão e painel, também usado pelo aplicativo.
- `servidor/`: servidor local, usado pelos dois.
- `servidor/celular/`: página aberta no celular.
- `testes/`: `node --test testes/servidor.test.js`
- `API.md`: API para os futuros aplicativos.

## Licença
[MIT](LICENSE)

### Terceiros
`servidor/lib/qrcode/` contém o gerador de QR Code de Kazuhiko Arase (MIT, ver o cabeçalho de `index.js`), na versão distribuída com o [qrcode-terminal](https://github.com/gtanner/qrcode-terminal) (Apache-2.0, ver `LICENSE`), sem modificações.
