import { SalesChart, type Summary } from "./sales-chart-view";
import { mount, useWidget } from "./shared";

function Screen() {
  const state = useWidget<Summary>("SalesChart");
  return <SalesChart {...state} />;
}

mount(<Screen />);
