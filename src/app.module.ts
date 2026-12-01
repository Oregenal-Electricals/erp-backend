import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { CommonModule } from './common/common.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { MastersModule } from './masters/masters.module';
import { UsersModule } from './users/users.module';
import { PermissionsModule } from './permissions/permissions.module';
import { SettingsModule } from './settings/settings.module';
import { ChangeRequestsModule } from './change-requests/change-requests.module';
import { DummyDataModule } from './dummy-data/dummy-data.module';
import { VisitorManagementModule } from './visitor-management/visitor-management.module';
import { VehicleManagementModule } from './vehicle-management/vehicle-management.module';
import { GateInwardModule } from './gate-inward/gate-inward.module';
import { StoreReceivingModule } from './store-receiving/store-receiving.module';
import { GateOutwardModule } from './gate-outward/gate-outward.module';
import { GatePassModule } from './gate-pass/gate-pass.module';
import { GateDashboardModule } from './gate-dashboard/gate-dashboard.module';
import { ItemMasterModule } from './item-master/item-master.module';
import { WarehouseModule } from './warehouse/warehouse.module';
import { VendorModule } from './vendors/vendor.module';
import { ProductModule } from './products/product.module';
import { ProductFamilyModule } from './product-families/product-family.module';
import { RawMaterialModule } from './raw-materials/raw-material.module';
import { HsnSacModule } from './hsn-sac/hsn-sac.module';
import { PriceListModule } from './price-lists/price-list.module';
import { PriceHistoryModule } from './price-history/price-history.module';
import { ProductRevisionModule } from './product-revisions/product-revision.module';
import { BomModule } from './bom/bom.module';
import { BomImportModule } from './bom-import/bom-import.module';
import { CustomFieldModule } from './custom-fields/custom-field.module';
import { PurchaseRequisitionModule } from './purchase-requisitions/purchase-requisition.module';
import { RfqModule } from './rfq/rfq.module';
import { VendorQuotationModule } from './vendor-quotations/vendor-quotation.module';
import { QuotationComparisonModule } from './quotation-comparison/quotation-comparison.module';
import { PurchaseOrderModule } from './purchase-orders/purchase-order.module';
import { PoApprovalModule } from './po-approvals/po-approval.module';
import { PoAmendmentModule } from './po-amendments/po-amendment.module';
import { PurchaseAnalyticsModule } from './purchase-analytics/purchase-analytics.module';
import { ImportOrderModule } from './import-orders/import-order.module';
import { ProformaInvoiceModule } from './proforma-invoices/proforma-invoice.module';
import { PaymentInstrumentModule } from './payment-instruments/payment-instrument.module';
import { ShipmentModule } from './shipments/shipment.module';
import { ShippingDocumentModule } from './shipping-documents/shipping-document.module';
import { CustomsEntryModule } from './customs-entries/customs-entry.module';
import { LandedCostModule } from './landed-costs/landed-cost.module';
import { GrnModule } from './grn/grn.module';
import { IqcModule } from './iqc/iqc.module';
import { StockLedgerModule } from './stock-ledger/stock-ledger.module';
import { RejectedStockModule } from './rejected-stock/rejected-stock.module';
import { RackBinModule } from './rack-bin/rack-bin.module';
import { StockPutawayModule } from './stock-putaway/stock-putaway.module';
import { StockBatchModule } from './stock-batches/stock-batch.module';
import { MaterialHoldDaysModule } from './material-hold-days/material-hold-days.module';
import { StockIssueModule } from './stock-issues/stock-issue.module';
import { StockTransferModule } from './stock-transfers/stock-transfer.module';
import { StockAdjustmentModule } from './stock-adjustments/stock-adjustment.module';
import { StockReportsModule } from './stock-reports/stock-reports.module';
import { InventoryValuationModule } from './inventory-valuation/inventory-valuation.module';
import { InventoryDashboardModule } from './inventory-dashboard/inventory-dashboard.module';
import { InventoryReportsModule } from './inventory-reports/inventory-reports.module';
import { WorkOrderModule } from './work-orders/work-order.module';
import { ManpowerModule } from './manpower/manpower.module';
import { OvertimeRequestModule } from './overtime-requests/overtime-request.module';
import { ContractorsModule } from './contractors/contractors.module';
import { GateMastersModule } from './gate-masters/gate-masters.module';
import { GateEventsModule } from './gate-events/gate-events.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { StageTransferModule } from './stage-transfers/stage-transfer.module';
import { DowntimeModule } from './downtime/downtime.module';
import { ReworkModule } from './rework/rework.module';
import { ScrapModule } from './scrap/scrap.module';
import { MrpModule } from './mrp/mrp.module';
import { RoutingModule } from './routing/routing.module';
import { CustomerModule } from './customers/customer.module';
import { ProductionIssueModule } from './production-issues/production-issue.module';
import { ProductionEntryModule } from './production-entries/production-entry.module';
import { ProductionQcModule } from './production-qc/production-qc.module';
import { FgReceiptModule } from './fg-receipts/fg-receipt.module';
import { CostSheetModule } from './production-cost-sheets/cost-sheet.module';
import { ProductionDashboardModule } from './production-dashboard/production-dashboard.module';
import { ProductionReportsModule } from './production-reports/production-reports.module';
import { ProductTargetModule } from './product-standard-productivity/product-target.module';
import { ProductionMaterialReturnModule } from './production-material-return/production-material-return.module';
import { MaterialIssueOverrideModule } from './material-issue-override/material-issue-override.module';
import { AdditionalMaterialRequestModule } from './additional-material-request/additional-material-request.module';
import { StockLocationBalanceModule } from './stock-location-balance/stock-location-balance.module';
import { StockLocationTransferModule } from './stock-location-transfer/stock-location-transfer.module';
import { RtvModule } from './rtv/rtv.module';
import { TraceModule } from './trace/trace.module';
import { ProductSellingPriceModule } from './product-selling-price/product-selling-price.module';
import { GrnDiscrepancyModule } from './grn-discrepancy/grn-discrepancy.module';
import { NcrModule } from './ncr/ncr.module';
import { CapaModule } from './capa/capa.module';
import { RcaModule } from './rca/rca.module';
import { OqcModule } from './oqc/oqc.module';
import { SupplierQualityModule } from './supplier-quality/supplier-quality.module';
import { ComplaintModule } from './customer-complaints/complaint.module';
import { QualityDashboardModule } from './quality-dashboard/quality-dashboard.module';
import { QualityReportsModule } from './quality-reports/quality-reports.module';
import { LeadsModule } from './leads/leads.module';
import { QuotationsModule } from './quotations/quotations.module';
import { CustomerPoModule } from './customer-po/customer-po.module';
import { RolesModule } from './roles/roles.module';
import { SalesOrdersModule } from './sales-orders/sales-orders.module';
import { DispatchPlanningModule } from './dispatch-planning/dispatch-planning.module';
import { DispatchReservationModule } from './dispatch-reservations/dispatch-reservation.module';
import { PickListModule } from './pick-lists/pick-list.module';
import { DispatchVerificationModule } from './dispatch-verifications/dispatch-verification.module';
import { DispatchPackingModule } from './dispatch-packing/dispatch-packing.module';
import { DispatchDocumentReadinessModule } from './dispatch-document-readiness/dispatch-document-readiness.module';
import { DispatchTransportModule } from './dispatch-transport/dispatch-transport.module';
import { DispatchLoadingModule } from './dispatch-loading/dispatch-loading.module';
import { DispatchConfirmationModule } from './dispatch-confirmation/dispatch-confirmation.module';
import { DispatchGateOutModule } from './dispatch-gate-out/dispatch-gate-out.module';
import { DispatchTrackingModule } from './dispatch-tracking/dispatch-tracking.module';
import { DispatchReconciliationModule } from './dispatch-reconciliation/dispatch-reconciliation.module';
import { DispatchModule } from './dispatch/dispatch.module';
import { DeliveryConfirmationModule } from './delivery-confirmation/delivery-confirmation.module';
import { AccountsModule } from './accounts/accounts.module';
import { VouchersModule } from './vouchers/vouchers.module';
import { ArModule } from './accounts-receivable/ar.module';
import { ApModule } from './accounts-payable/ap.module';
import { DebitNotesModule } from './debit-notes/debit-notes.module';
import { GstModule } from './gst/gst.module';
import { BankReconModule } from './bank-reconciliation/bank-recon.module';
import { FinancialReportsModule } from './financial-reports/financial-reports.module';
import { CreditControlModule } from './credit-control/credit-control.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AlertsModule } from './alerts/alerts.module';
import { WorkflowsModule } from './workflows/workflows.module';
import { CustomerItemMappingModule } from './customer-item-mapping/customer-item-mapping.module';
import { DeleteRequestModule } from './delete-requests/delete-request.module';
import { TasksModule } from './tasks/tasks.module';
import { DocumentsModule } from './documents/documents.module';
import { PdfEngineModule } from './pdf-engine/pdf-engine.module';
import { ExcelExportModule } from './excel-export/excel-export.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { MisReportsModule } from './mis-reports/mis-reports.module';
import { EmployeesModule } from './employees/employees.module';
import { AttendanceModule } from './attendance/attendance.module';
import { LeaveManagementModule } from './leave-management/leave-management.module';
import { PayrollModule } from './payroll/payroll.module';
import { PfEsiModule } from './pf-esi/pf-esi.module';
import { TdsModule } from './tds/tds.module';
import { SalarySlipModule } from './salary-slip/salary-slip.module';
import { HrReportsModule } from './hr-reports/hr-reports.module';
import { TrainingModule } from './training/training.module';
import { VendorPortalModule } from './vendor-portal/vendor-portal.module';
import { CustomerPortalModule } from './customer-portal/customer-portal.module';
import { IotModule } from './iot/iot.module';
import { AccountingModule } from './accounting/accounting.module';
import { UiControlModule } from './ui-control/ui-control.module';
import { LoggerMiddleware } from './common/middleware/logger.middleware';
import configuration from './config/configuration';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: ['.env'],
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
    ScheduleModule.forRoot(),
    PrismaModule,
    CommonModule,
    HealthModule,
    AuthModule,
    UiControlModule,
    MastersModule,
    UsersModule,
    PermissionsModule,
    SettingsModule,
    ChangeRequestsModule,
    DummyDataModule,
    VisitorManagementModule,
    VehicleManagementModule,
    GateInwardModule,
    StoreReceivingModule,
    GateOutwardModule,
    GatePassModule,
    GateDashboardModule,
    ItemMasterModule,
    WarehouseModule,
    VendorModule,
    ProductModule,
    ProductFamilyModule,
    RawMaterialModule,
    HsnSacModule,
    PriceListModule,
    PriceHistoryModule,
    ProductRevisionModule,
    BomModule,
    BomImportModule,
    CustomFieldModule,
    PurchaseRequisitionModule,
    RfqModule,
    VendorQuotationModule,
    QuotationComparisonModule,
    PurchaseOrderModule,
    PoApprovalModule,
    PoAmendmentModule,
    PurchaseAnalyticsModule,
    MisReportsModule,
    EmployeesModule,
    AttendanceModule,
    LeaveManagementModule,
    PayrollModule,
    PfEsiModule,
    TdsModule,
    SalarySlipModule,
    HrReportsModule,
    TrainingModule,
    VendorPortalModule,
    CustomerPortalModule,
    IotModule,
    AccountingModule,
    ImportOrderModule,
    ProformaInvoiceModule,
    PaymentInstrumentModule,
    ShipmentModule,
    ShippingDocumentModule,
    CustomsEntryModule,
    LandedCostModule,
    GrnModule,
    IqcModule,
    StockLedgerModule,
    RejectedStockModule,
    RackBinModule,
    StockPutawayModule,
    StockBatchModule,
    MaterialHoldDaysModule,
    StockIssueModule,
    StockTransferModule,
    StockAdjustmentModule,
    StockReportsModule,
    InventoryValuationModule,
    InventoryDashboardModule,
    InventoryReportsModule,
    WorkOrderModule,
    ManpowerModule,
    OvertimeRequestModule,
    ContractorsModule,
    GateMastersModule,
    GateEventsModule,
    AuditLogModule,
    StageTransferModule,
    DowntimeModule,
    ReworkModule,
    ScrapModule,
    MrpModule,
    RoutingModule,
    CustomerModule,
    ProductionIssueModule,
    ProductionEntryModule,
    ProductionQcModule,
    FgReceiptModule,
    CostSheetModule,
    ProductionDashboardModule,
    ProductionReportsModule,
    ProductTargetModule,
    ProductionMaterialReturnModule,
    MaterialIssueOverrideModule,
    AdditionalMaterialRequestModule,
    StockLocationBalanceModule,
    StockLocationTransferModule,
    RtvModule,
    TraceModule,
    ProductSellingPriceModule,
    GrnDiscrepancyModule,
    NcrModule,
    CapaModule,
    RcaModule,
    OqcModule,
    SupplierQualityModule,
    ComplaintModule,
    QualityDashboardModule,
    QualityReportsModule,
    LeadsModule,
    QuotationsModule,
    CustomerPoModule,
    RolesModule,
    SalesOrdersModule,
    DispatchPlanningModule,
    DispatchReservationModule,
    PickListModule,
    DispatchVerificationModule,
    DispatchPackingModule,
    DispatchDocumentReadinessModule,
    DispatchTransportModule,
    DispatchLoadingModule,
    DispatchConfirmationModule,
    DispatchGateOutModule,
    DispatchTrackingModule,
    DispatchReconciliationModule,
    DispatchModule,
    DeliveryConfirmationModule,
    AccountsModule,
    VouchersModule,
    ArModule,
    ApModule,
    DebitNotesModule,
    GstModule,
    BankReconModule,
    FinancialReportsModule,
    CreditControlModule,
    NotificationsModule,
    AlertsModule,
    WorkflowsModule,
    CustomerItemMappingModule,
    DeleteRequestModule,
    TasksModule,
    DocumentsModule,
    PdfEngineModule,
    ExcelExportModule,
    AnalyticsModule,
    MisReportsModule,
    EmployeesModule,
    AttendanceModule,
    LeaveManagementModule,
    PayrollModule,
    PfEsiModule,
    TdsModule,
    SalarySlipModule,
    HrReportsModule,
    TrainingModule,
    VendorPortalModule,
    CustomerPortalModule,
    IotModule,
    AccountingModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware).forRoutes('*');
  }
}
