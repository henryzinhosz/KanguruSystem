/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  MANAGER = 'MANAGER',
  SELLER = 'SELLER',
  OPERATOR = 'OPERATOR',
  // Painel da Rede (franqueadora): so leitura das franquias da rede.
  NETWORK_OWNER = 'NETWORK_OWNER',
  NETWORK_MANAGER = 'NETWORK_MANAGER',
  // Atendente do CRM (vendedor com usuario e senha): so abre o CRM, nada do ERP.
  CRM_ATTENDANT = 'CRM_ATTENDANT'
}

export const isNetworkRole = (role: UserRole | string | undefined) =>
  role === UserRole.NETWORK_OWNER || role === UserRole.NETWORK_MANAGER;

export interface User {
  id: string;
  name: string;
  role: UserRole;
  tenantId: string | null;
  unitId: string;
  planCode: string | null;
  subscriptionStatus: 'ATIVO' | 'ATRASADO' | 'BLOQUEADO' | 'CANCELADO' | null;
  // Gerente de loja: areas liberadas e lojas que acessa (nulo = administrador, tudo).
  permissions?: ErpPermissions | null;
  storeIds?: string[] | null;
  // Login da rede (franqueadora).
  networkId?: string | null;
  networkName?: string | null;
}

// Areas do ERP que o dono libera para cada gerente (Configuracoes fica sempre so com o dono).
export type ErpArea = 'relatorios' | 'estoque' | 'servicos' | 'clientes' | 'troca_gamer' | 'financeiro' | 'fornecedores' | 'agencia' | 'crm';
export type ErpPermissions = Partial<Record<ErpArea, boolean>>;

export const ERP_AREA_LABELS: Record<ErpArea, string> = {
  relatorios: 'Relatórios Gerais',
  estoque: 'Catálogo & Estoque',
  servicos: 'Serviços / OS',
  clientes: 'Clientes',
  troca_gamer: 'Trocas Gerais',
  financeiro: 'Caixa e Contas + Resultados',
  fornecedores: 'Fornecedores',
  agencia: 'Agência de IA',
  crm: 'CRM',
};

export const DEFAULT_MANAGER_PERMISSIONS: ErpPermissions = {
  relatorios: true,
  estoque: true,
  servicos: true,
  clientes: true,
  troca_gamer: true,
  financeiro: false,
  fornecedores: false,
  agencia: false,
  crm: false,
};

export interface TenantUser {
  authUid: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'MANAGER' | string;
  stores: string[];
  permissions: ErpPermissions | null;
  isActive: boolean;
  lastSignInAt: string | null;
}

export type SubscriptionStatus = 'ATIVO' | 'ATRASADO' | 'BLOQUEADO' | 'CANCELADO';

export interface PdvOperatorPermissions {
  canRegisterSales: boolean;
  canApplyDiscount: boolean;
  canCancelSales: boolean;
  canOpenCash: boolean;
  canCloseCash: boolean;
}

export interface PdvOperator {
  id: string;
  tenantId: string;
  unitId: string | null;
  code: string | null; // 2 digitos (01-99), unico por loja entre os ativos
  name: string;
  permissions: PdvOperatorPermissions;
  isActive: boolean;
  monthlyGoal?: number | null; // meta do mes em R$ (relatorio do PDV; migration 20261118)
  createdAt: string;
  updatedAt: string;
}

export type PosTerminalActivationStatus = 'PENDENTE' | 'USADO' | 'EXPIRADO' | 'REVOGADO';

export interface PosTerminalActivation {
  id: string;
  codeHash: string;
  tenantId: string;
  unitId: string;
  terminalLabel: string;
  expiresAt: string;
  usedAt: string | null;
  usedByAuthUid: string | null;
  revokedAt: string | null;
  createdAt: string;
  status: PosTerminalActivationStatus;
}

export interface PlatformPosTerminal {
  id: string;
  unitId: string;
  name: string;
  activatedAt: string | null;
  lastUsedAt: string | null;
  openCashAt: string | null;
}

export interface PlatformTenant {
  id: string;
  legalName: string | null;
  tradeName: string | null;
  cnpj: string | null;
  storeCount: number;
  subscriptionStatus: SubscriptionStatus | null;
  createdAt: string;
}

export interface PlatformTenantDetails {
  tenant: {
    id: string;
    legalName: string | null;
    tradeName: string | null;
    cnpj: string | null;
    planCode: string | null;
    subscriptionStatus: SubscriptionStatus | null;
    createdAt: string;
  };
  stores: Array<{
    unitId: string;
    tradeName: string | null;
    legalName: string | null;
    cnpj: string | null;
    createdAt: string;
  }>;
  users: Array<{
    authUid: string;
    email: string | null;
    role: UserRole;
    unitId: string | null;
    createdAt: string | null;
  }>;
}

export interface StoreUnit {
  id: string;
  name: string;
  isStore: boolean; // central is logist hub, others are physical stores
}

export type CardCondition = 'PSA_10' | 'NEAR_MINT' | 'LIGHTLY_PLAYED' | 'MODERATELY_PLAYED' | 'DAMAGED';

export interface ProductVariation {
  id: string;
  name: string; // e.g. "Preto / 1TB"
  skuSuffix: string;
}

export interface KitItem {
  productId: string;
  variationId?: string;
  quantity: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: string; // 'Computadores' | 'Peças' | 'Videogames' | 'Cards' | 'Outros'
  brand: string;
  costPrice: number;
  sellPrice: number;
  ncm: string;
  warrantyMonths: number; // calculated warranty automatically from purchase date
  warrantyDays?: number | null; // garantia em dias (vale no lugar dos meses); null = usa os meses
  isSerialized: boolean; // true for consoles, notebooks, motherboards, GPUs
  isUsed: boolean; // used vs new
  // Estado (migration 20261216): Novo / Seminovo / Recondicionado. undefined = banco sem a coluna.
  condition?: ProductCondition;
  variations?: ProductVariation[];
  isKit?: boolean;
  kitItems?: KitItem[];
  minStock?: number | null; // estoque minimo para alertas; null = nao definido (usa o padrao)
  maxDiscountPercent?: number | null; // limite de desconto do produto no PDV; null = usa o padrao da loja
  cashbackPercent?: number | null; // cashback do CRM (20261225); null = nao gera; undefined = coluna ainda nao existe
  // Dados fiscais (2.8a), preenchidos produto a produto. Listas fixas: ver db/fiscal.ts.
  cest?: string | null;
  icmsOrigin?: string | null;
  icmsCst?: string | null;
  csosn?: string | null;
  icmsRate?: number | null;
  icmsReduction?: number | null;
  taxBurdenPercent?: number | null;
  // Arquivado (juntado a outro produto): some do catalogo, mas as vendas antigas continuam apontando.
  archivedAt?: string | null;
  archivedInto?: string | null;
  // PC criado pelo Orcamento de PC: vendido (sem estoque) some do catalogo.
  quoteId?: string | null;
  // Peca avulsa criada no PDV (migration 20261207); costPending = custo ainda nao informado.
  loosePart?: boolean;
  costPending?: boolean;
}

// Item da Troca Gamer na hora de estocar (varios itens, migration 20261206).
export interface TradeInStockLine {
  skip?: boolean;
  productId?: string | null;
  newProduct?: {
    sku: string;
    name: string;
    category: string;
    sellPrice: number;
    warrantyMonths: number;
    isSerialized: boolean;
    ncm: string;
    cest: string | null;
    icmsOrigin: string | null;
    icmsCst: string | null;
    csosn: string | null;
    icmsRate: number | null;
    icmsReduction: number | null;
    taxBurdenPercent: number | null;
  } | null;
  quantity: number;
  unitCost: number;
  serials?: { serialNumber: string; imei?: string | null }[];
}

export interface TradeInStockResult {
  productId: string;
  quantity: number;
  serials: string[];
}

// Custo medio de um produto em uma loja (sem serial: media ponderada;
// com serial: media das unidades em estoque).
export interface ProductStoreCost {
  productId: string;
  unitId: string;
  avgCost: number;
  unitCount: number | null; // so para serializados: unidades em estoque
}

export interface StockEntryLine {
  unitId: string;
  quantity: number;
}

export type ProductCondition = 'NOVO' | 'SEMINOVO' | 'RECONDICIONADO';

export interface Service {
  id: string;
  sku: string;
  name: string;
  category: string;
  sellPrice: number;
  // Custo fixo por servico (material + tecnico). So o ERP ve; congelado na venda (migration 20261215).
  costPrice: number;
  isActive: boolean;
  // NFS-e Nacional: codigo de tributacao nacional (6 digitos), NBS (9), codigo municipal e texto da nota.
  nfseServiceCode?: string;
  nfseNbsCode?: string;
  nfseMunicipalCode?: string;
  nfseDescription?: string;
}

export interface SaleServiceInvoice {
  id: string;
  saleId: string;
  status: 'PENDENTE' | 'AUTORIZADA' | 'ERRO' | 'CANCELADA';
  number: string | null;
  danfseUrl: string | null;
  xmlUrl: string | null;
  message: string | null;
  environment: string | null;
  amount: number;
}

export interface StockQuantity {
  unitId: string;
  qty: number;
  serials?: string[]; // if isSerialized is true, array of serial numbers
  cardConditions?: { [key in CardCondition]?: number }; // if category is 'Cards'
}

export interface StockInventory {
  productId: string;
  quantities: { [unitId: string]: StockQuantity };
}

export interface SerializedStockEntryUnit {
  serialNumber: string;
  imei?: string;
  unitCost?: number;
}

export type MovementType = 'ENTRADA' | 'SAIDA' | 'PERDA' | 'TRANSFERENCIA';

export interface StockMovement {
  id: string;
  productId: string;
  variationId?: string;
  fromUnitId: string | 'FORNECEDOR';
  toUnitId: string | 'CLIENTE' | 'PERDA';
  type: MovementType;
  quantity: number;
  serials?: string[];
  cardCondition?: CardCondition;
  operatorId: string;
  operatorName: string;
  timestamp: string; // ISO string
  reason: string;
}

// Cliente do franqueado (todas as lojas). CPF e nome so mudam pelo ERP.
export interface Customer {
  id: string;
  code: number;
  cpf: string;
  name: string;
  phone: string;
  email: string | null;
  cep: string | null;
  address: string | null;
  addressNumber: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
  lgpdConsent: boolean;
  lgpdConsentAt: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface SaleItem {
  itemType?: 'PRODUCT' | 'SERVICE';
  productId?: string;
  serviceId?: string;
  variationId?: string;
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  lineTotal?: number;
  serials?: string[]; // serials linked to this item
  // Congelados pelo servidor na venda.
  itemSku?: string;
  itemName?: string;
  cardCondition?: CardCondition;
  // Custo congelado pelo servidor no momento da venda (a partir da 2.7b).
  unitCost?: number;
  costTotal?: number;
}

export type PaymentMethod = 'DINHEIRO' | 'PIX' | 'CREDITO' | 'DEBITO';

// Metodos que podem aparecer em vendas vindas do PDV (inclui o legado
// 'DIVIDIDO', gravado quando a venda tem 2+ linhas em sale_payments).
export type SalePaymentLineMethod = PaymentMethod | 'VOUCHER' | 'CREDIARIO' | 'CASHBACK';
export type SalePaymentMethod = SalePaymentLineMethod | 'DIVIDIDO';

export interface SalePaymentLine {
  paymentMethod: SalePaymentLineMethod;
  amount: number; // valor aplicado (troco nao entra; em reserva, ja sem o sinal)
  installments: number;
  feePercent?: number | null; // taxa da maquininha gravada na venda (% ; cartao)
}

// Quando o dinheiro cai na conta, por loja (previsao de recebimentos, migration 20261202).
// IMMEDIATE = no dia da venda; BUSINESS_DAYS = N dias uteis depois; INSTALLMENTS = credito
// parcela por parcela (30, 60, 90 dias...).
export interface SettlementRule {
  mode: 'IMMEDIATE' | 'BUSINESS_DAYS' | 'INSTALLMENTS';
  days: number;
}

export interface SettlementRules {
  pix: SettlementRule;
  debito: SettlementRule;
  credito: SettlementRule;
  businessDays: 'MON_SAT' | 'MON_FRI';
  extraHolidays: string[]; // "MM-DD", vale todo ano
  stoneCodes?: string[];   // Stonecodes desta loja (importacao do extrato da Stone)
}

export const SALE_PAYMENT_METHOD_LABELS: Record<SalePaymentMethod, string> = {
  DINHEIRO: 'Dinheiro',
  PIX: 'Pix',
  CREDITO: 'Crédito',
  DEBITO: 'Débito',
  VOUCHER: 'Voucher',
  CREDIARIO: 'Crediário',
  CASHBACK: 'Cashback',
  DIVIDIDO: 'Dividido',
};

export type SaleStatus = 'CONCLUIDA' | 'PENDENTE_APROVACAO' | 'CANCELADA' | 'REJEITADA';

export interface Sale {
  id: string;
  cashClosed?: boolean; // venda de caixa do PDV ja fechado: estorno bloqueado (usar Trocar/Devolver no PDV)
  invoiceNumber: string;
  unitId: string;
  items: SaleItem[];
  paymentMethod: SalePaymentMethod;
  payments?: SalePaymentLine[]; // linhas de sale_payments (vendas do PDV a partir da 2.7)
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  operatorId: string;
  operatorName: string;
  clientCpf?: string;
  clientName?: string;
  timestamp: string;
  status: SaleStatus;
  requiresApproval: boolean;
  approvedBy?: string; // admin who approved cancellation or high-value override
  // Vendedor congelado na venda (PDV). Em reserva convertida e quem criou a reserva.
  sellerCode?: string;
  sellerName?: string;
  // Quem finalizou no PDV (difere do vendedor so em reserva convertida).
  finalizedByName?: string;
  // Cupom (2.8a): numero 00001.. por loja, recomeca todo mes; tipo Nao Fiscal / NFC-e.
  receiptNumber?: number;
  receiptPeriod?: string;
  fiscalType?: 'NAO_FISCAL' | 'NFCE';
  // NFC-e (2.8b): situacao e dados devolvidos pela Sefaz via Focus.
  fiscalStatus?: NfceStatus;
  nfceNumber?: string;
  nfceSeries?: string;
  nfceKey?: string;
  nfceEnvironment?: 'homologacao' | 'producao';
  nfceXmlUrl?: string;
  nfceDanfeUrl?: string;
  nfceMessage?: string;
  nfceAuthorizedAt?: string;
  // Emitida em contingencia (Sefaz fora do ar) e ainda nao efetivada pela Sefaz.
  nfceContingencyPending?: boolean;
  // Trocas/devolucoes (2.9) desta venda.
  returns?: SaleReturnInfo[];
}

export interface SaleReturnInfo {
  id: string;
  returnNumber: number;
  createdAt: string;
  refundMethod: 'TROCA' | 'VALE' | 'DINHEIRO' | 'PIX' | 'CREDITO' | 'DEBITO';
  totalAmount: number;
  // Parte paga com cashback que voltou ao cliente como cashback (20261225); fora do totalAmount.
  cashbackAmount?: number;
  // Custo das unidades que voltaram ao estoque (avariado continua como custo).
  costBack: number;
  reason: string;
  fiscalStatus?: 'PENDENTE' | 'AUTORIZADA' | 'ERRO';
  nfeNumber?: string;
  nfeXmlUrl?: string;
  nfeDanfeUrl?: string;
}

export type NfceStatus = 'PENDENTE' | 'AUTORIZADA' | 'ERRO' | 'CANCELADA';

export interface StoreNfceStatus {
  unitId: string;
  configured: boolean;
  environment: 'homologacao' | 'producao' | null;
}

export interface Expense {
  id: string;
  unitId: string;
  description: string;
  category: string; // 'Aluguel' | 'Água/Luz' | 'Salários' | 'Manutenção' | 'Compras Urgentes' | 'Outros'
  amount: number;
  operatorId: string;
  operatorName: string;
  timestamp: string;
}

export interface TradeIn {
  id: string;
  sellerName: string;
  sellerCpf: string;
  itemDescription: string;
  category: string; // 'Videogames' | 'Jogos' | 'Cards' | 'Outros'
  condition: string; // e.g. "Excelente", "Near Mint", etc.
  valuationAmount: number; // purchase price offered
  operatorId: string;
  operatorName: string;
  unitId: string; // 'loja_1' | 'loja_2' | 'loja_3'
  timestamp: string;
  status: 'AVALIADO' | 'APROVADO' | 'CANCELADO';
  createdProductId?: string; // product ID entered into stock after confirmation
  // Troca Gamer registrada no PDV (migration 20261103)
  tradeNumber?: number;
  sellerPhone?: string;
  sellerAddress?: string;
  sellerDocument?: string;
  serialNumber?: string;
  imei?: string;
  accessories?: string;
  paymentMethod?: 'VALE' | 'DINHEIRO' | 'PIX';
  staffCode?: string;
  staffName?: string;
  // Avaliacao de iPhone (migration 20261129); vazio = videogame
  deviceType?: 'VIDEOGAME' | 'IPHONE';
  evaluation?: TradeInPhoneEvaluation;
}

export interface TradeInPhoneEvaluation {
  modelName: string;
  storage: string;
  grade: 'A' | 'B' | 'C';
  battery: number;
  cashValue: number;
  creditValue: number;
  bonusPercent: number;
  tableValue: number;
  aboveTable: boolean;
}

// Tabela de avaliacao de iPhone da empresa (Troca Gamer).
export interface TradeInPhoneModel {
  id: string;
  modelName: string;
  storage: string;
  baseValue: number;
  gradeAPercent: number;
  gradeBPercent: number;
  gradeCPercent: number;
  batteryDeduction: number;
  isActive: boolean;
  sortOrder: number;
  updatedAt?: string;
  updatedByName?: string;
}

// Dados para estocar o videogame da Troca Gamer (produto serializado + unidade com serial real).
export interface TradeInApproval {
  sku: string; // vazio = codigo automatico
  name: string;
  sellPrice: number;
  warrantyMonths: number;
  serialNumber: string;
  imei: string;
  ncm: string;
  cest: string | null;
  icmsOrigin: string | null;
  icmsCst: string | null;
  csosn: string | null;
  icmsRate: number | null;
  icmsReduction: number | null;
  taxBurdenPercent: number | null;
}

// DEVOLVIDO = devolvido ao cliente sem conserto.
export type WorkOrderStatus = 'AGUARDANDO_PECA' | 'EM_ANALISE' | 'PRONTO' | 'ENTREGUE' | 'DEVOLVIDO';

export interface WorkOrderItem {
  serviceId: string;
  sku: string;
  name: string;
  price: number;
}

export interface WorkOrder {
  id: string;
  osNumber: string;
  clientName: string;
  clientPhone: string;
  equipment: string;
  problemDescription: string;
  status: WorkOrderStatus;
  partsCost: number;
  laborCost: number;
  totalCost: number;
  linkedSerial?: string; // link to inventory serial or past sale warranty
  unitId: string;
  operatorId: string;
  operatorName: string;
  timestamp: string;
  // OS aberta pelo PDV (numeracao por loja, servicos do cadastro, venda ligada).
  orderNumber?: number;
  clientCpf?: string;
  equipmentType?: string;
  accessories?: string;
  entryCondition?: string;
  notes?: string;
  items?: WorkOrderItem[];
  expectedDate?: string;
  staffCode?: string;
  staffName?: string;
  saleId?: string;
  paidAt?: string;
  deliveredAt?: string;
  deliveredByName?: string;
  warrantyUntil?: string;
}

export interface StoreConfig {
  unitId: string;
  fixedCost: number; // for break-even calc
  maxItemDiscountPercent: number;
  tradeName?: string;
  legalName?: string;
  cnpj?: string;
  stateRegistration?: string;
  address?: string;
  phone?: string;
  contactEmail?: string;
  // Texto das regras impresso no voucher de reserva do PDV (vazio = texto padrao).
  reservationVoucherTerms?: string;
  // Texto das declaracoes do termo da Troca Gamer (vazio = texto padrao).
  tradeInTerms?: string;
  // Condicoes dos comprovantes da Ordem de Servico (vazio = texto padrao).
  workOrderTerms?: string;
  workOrderDeliveryTerms?: string;
  instagram?: string; // perfil da loja (QR code do cupom)
  exchangeDays?: number; // prazo de troca em dias (2.9; padrao 7)
  quoteMinMargin?: number; // margem minima do orcamento de PC (%); abaixo pede senha Gerente
  quoteInstallmentMarkup?: number; // acrescimo no 12x do orcamento (%)
  quoteValidDays?: number; // validade padrao do orcamento (dias)
  tradeInCreditBonus?: number; // bonus do vale-troca na Troca Gamer de iPhone (%; padrao 10)
  pixKey?: string; // chave Pix da loja (mensagem de cobranca das contas a receber)
  // NFS-e Nacional: inscricao municipal, municipio (IBGE) e opcao do Simples (1 nao optante, 2 MEI, 3 ME/EPP).
  municipalRegistration?: string;
  cityIbgeCode?: string;
  simplesNacionalOption?: '1' | '2' | '3';
  // Taxas do cartao em % (calculadora de juros do PDV): debito e credito de 1x a 21x.
  cardFeeTable?: CardFeeTable | null;
  // Quando o dinheiro de cada forma cai na conta (nulo = padrao; undefined = coluna ainda nao existe).
  settlementRules?: SettlementRules | null;
  // Diferenca de caixa (R$) a partir da qual o ERP mostra alerta (migration 20261118; padrao 10).
  cashDifferenceAlert?: number;
  paymentFees: {
    DINHEIRO: number; // percentage (e.g. 0)
    PIX: number; // percentage (e.g. 0.005 = 0.5%)
    CREDITO: number; // percentage (e.g. 0.035 = 3.5%)
    DEBITO: number; // percentage (e.g. 0.019 = 1.9%)
  };
}

export interface CardFeeTable {
  // Taxa REAL da maquininha (descontada do lucro).
  debito: number;
  credito: number[]; // ate 21 valores: posicao 0 = 1x ... posicao 20 = 21x
  // Taxa COBRADA DO CLIENTE (calculadora e "Repassar taxa" do PDV). null = usa a real; 0 = sem acrescimo.
  cliente?: {
    debito: number | null;
    credito: Array<number | null>;
  };
}

export interface Supplier {
  id: string;
  name: string;
  cnpj: string;
  contact: string;
  category: string;
  historyCount: number;
  phone?: string;
  website?: string;
  // Marcas que este fornecedor repõe (reserva de reposição, migration 20261209). So leitura aqui:
  // quem grava e a funcao set_brand_supplier (Caixa e Bancos > Ligar marcas).
  brands?: string[];
}

// Contas a pagar (migration 20261130). Paga = vira despesa na data do pagamento.
export type PayableMethod = 'BOLETO' | 'PIX' | 'TRANSFERENCIA' | 'CARTAO' | 'DINHEIRO' | 'DEBITO_AUTOMATICO';
export type PayableStatus = 'PENDENTE' | 'PAGO' | 'CANCELADO';

export interface PayableBill {
  id: string;
  unitId: string;
  description: string;
  supplierId: string | null;
  supplierName: string | null;
  category: string;
  amount: number;
  dueDate: string; // AAAA-MM-DD
  paymentMethod: PayableMethod | null;
  barcode: string | null;
  pixKey: string | null;
  invoiceNumber: string | null;
  notes: string | null;
  attachmentPath: string | null;
  attachmentName: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  recurrenceId: string | null;
  status: PayableStatus;
  paidAt: string | null;
  paidAmount: number | null;
  paidMethod: PayableMethod | null;
  paidByName: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface PayableRecurrence {
  id: string;
  unitId: string;
  description: string;
  supplierId: string | null;
  supplierName: string | null;
  category: string;
  amount: number;
  paymentMethod: PayableMethod | null;
  pixKey: string | null;
  notes: string | null;
  dueDay: number;
  monthsAhead: number;
  isActive: boolean;
}

export interface SupplierInvoiceReminder {
  id: string;
  supplierId: string;
  supplierName: string;
  description: string;
  amount: number;
  dueDate: string;
  installments: string;
  status: 'PENDENTE' | 'PAGO';
  notes?: string;
  createdAt: string;
}

// Balanco de estoque (checklist): contado x sistema no momento da contagem.
export type StockCountStatus = 'ABERTO' | 'SALVO' | 'APROVADO' | 'CANCELADO';

export interface StockCountItem {
  productId: string;
  countedQty: number;
  systemQty: number;
  countedSerials: string[];
  systemSerials: string[];
  reservedSerials: string[];
  countedByName?: string;
  updatedAt: string;
}

export interface StockCount {
  id: string;
  unitId: string;
  countNumber: number;
  status: StockCountStatus;
  categories: string[] | null;
  notes?: string;
  createdByName?: string;
  createdAt: string;
  savedAt?: string;
  approvedAt?: string;
  approvedByName?: string;
  items: StockCountItem[];
}
