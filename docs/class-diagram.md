# Domain Class Diagram — Noor Marketing ERP (`20` Mongoose Models)

```mermaid
classDiagram
  class User {
    +ObjectId _id
    +String username
    +String role
    +Boolean isActive
    +Number tokenVersion
  }

  class Retailer {
    +ObjectId _id
    +String shopName
    +Number creditLimit
    +Boolean isManualLimit
    +Number creditTermsDays
    +Number outstandingBalance
    +Boolean creditFrozen
    +Boolean isActive
  }

  class Product {
    +ObjectId _id
    +String sku
    +String productCode
    +Number basePrice
    +Number mrp
    +Number stockCount
    +String restockStatus
    +String classification
    +Number reorderPoint
  }

  class Order {
    +ObjectId _id
    +String status
    +String paymentTerms
    +Number netPayable
    +String clientSyncId
    +String deliveryFailureReason
  }

  class Delivery {
    +ObjectId _id
    +String status
    +Number paymentCollected
    +String paymentMode
  }

  class Collection {
    +ObjectId _id
    +String clientType
    +Number amountCollected
    +String discountStatus
    +String clientSyncId
  }

  class Payment {
    +ObjectId _id
    +Number amount
    +String method
    +String status
    +String clientSyncId
  }

  class Quotation {
    +String quotationNumber
    +String marginStatus
    +String status
  }

  class Estimate {
    +String estimateNumber
    +Number finalAmount
    +String status
  }

  class ProjectOrder {
    +String projectName
    +String quotationStatus
    +String orderStatus
  }

  class Supplier {
    +String name
    +Number creditPeriodDays
  }

  class PurchaseOrder {
    +String poNumber
    +String status
    +Number totalAmount
  }

  class InventoryTransaction {
    +String type
    +Number quantity
    +Number previousStock
    +Number newStock
  }

  class StockException {
    +Number systemCount
    +Number actualCount
    +Number discrepancy
    +String status
  }

  class CreditRequest {
    +Number requestedAmount
    +String status
  }

  class BeatCheckIn {
    +Number distanceMeters
    +Boolean geofenceVerified
    +String outcome
  }

  class Incentive {
    +Number amount
    +String paidStatus
  }

  class Notification {
    +String recipientRole
    +Boolean isRead
  }

  class AuditLog {
    +String action
    +String targetId
    +Object details
  }

  class SystemLease {
    +String key
    +String kind
    +Date expiresAt
  }

  User "1" --> "*" Retailer : assignedSalesman
  User "1" --> "*" Order : salesman
  Retailer "1" --> "*" Order : retailer
  Order "*" --> "*" Product : items
  Order "1" --> "0..1" Delivery : order
  Retailer "1" --> "*" Collection : retailer
  Retailer "1" --> "*" Payment : retailer
  Order "0..1" --> "*" Payment : orderId
  Retailer "0..1" --> "*" Quotation : retailer
  Quotation "0..1" --> "0..1" Order : convertedOrderId
  Retailer "0..1" --> "*" Estimate : retailer
  Estimate "0..1" --> "0..1" Order : convertedSalesOrderId
  Retailer "0..1" --> "*" ProjectOrder : retailer
  Supplier "1" --> "*" PurchaseOrder : supplier
  PurchaseOrder "*" --> "*" Product : items
  Product "1" --> "*" InventoryTransaction : productId
  Product "1" --> "*" StockException : product
  Retailer "1" --> "*" CreditRequest : retailer
  User "1" --> "*" BeatCheckIn : salesman
  Retailer "1" --> "*" BeatCheckIn : retailer
  User "1" --> "*" Incentive : salesman
  Order "0..1" --> "*" Incentive : order
  User "0..1" --> "*" Notification : recipientId
  User "0..1" --> "*" AuditLog : performedBy
```
