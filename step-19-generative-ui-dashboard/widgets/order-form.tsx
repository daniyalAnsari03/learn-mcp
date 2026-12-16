import { OrderForm, type Choices } from "./order-form-view";
import { mount, useWidget } from "./shared";

function Screen() {
  const state = useWidget<Choices>("OrderForm");
  return <OrderForm {...state} />;
}

mount(<Screen />);
