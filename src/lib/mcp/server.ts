import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerViaturas } from "@/lib/mcp/tools/viaturas";
import { registerFotos } from "@/lib/mcp/tools/fotos";
import { registerAnuncios } from "@/lib/mcp/tools/anuncios";
import { registerLeads } from "@/lib/mcp/tools/leads";
import { registerGastos } from "@/lib/mcp/tools/gastos";
import { registerHoras, registerOficina } from "@/lib/mcp/tools/oficina";
import { registerIntegracoes } from "@/lib/mcp/tools/integracoes";
import { registerRelatorios } from "@/lib/mcp/tools/relatorios";
import { registerOutros } from "@/lib/mcp/tools/outros";
import { registerPrompts, registerResources } from "@/lib/mcp/resources";

const INSTRUCTIONS = `Backoffice de um stand de automóveis e motas (Portugal).
- Trabalha com as permissões de quem ligou o conector: se uma área for recusada, a conta não tem esse separador.
- As viaturas indicam-se por id, slug ou matrícula. Os preços estão em euros; as datas em AAAA-MM-DD (hora de Lisboa).
- Todas as listagens são paginadas (limite/pagina); usa filtros em vez de pedir tudo.
- Antes de ações destrutivas (apagar, vender, reservar, despublicar, mudar acessos) confirma com o utilizador.
- Vender: concluir_venda (no contacto) ou mudar_estado_viatura com estado sold, preço e data.
- Os dados de referência (estados, categorias, marcas) estão nos recursos backoffice://referencia/*.`;

/** Um servidor novo por pedido (sem estado): regista tudo e responde. */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: "backoffice-stand", title: "Backoffice do stand", version: "1.0.0" },
    { instructions: INSTRUCTIONS, capabilities: { tools: {}, resources: {}, prompts: {} } },
  );
  registerViaturas(server);
  registerFotos(server);
  registerAnuncios(server);
  registerLeads(server);
  registerGastos(server);
  registerOficina(server);
  registerHoras(server);
  registerIntegracoes(server);
  registerRelatorios(server);
  registerOutros(server);
  registerResources(server);
  registerPrompts(server);
  return server;
}
