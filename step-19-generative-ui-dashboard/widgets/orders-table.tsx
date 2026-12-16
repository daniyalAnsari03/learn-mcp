import { OrdersTable, type Page } from "./orders-table-view";
import { mount, useWidget } from "./shared";

function Screen() {
  const state = useWidget<Page>("OrdersTable");
  return <OrdersTable {...state} />;
}

mount(<Screen />);
