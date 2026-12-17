import { MyPlan, type PlanData } from "./my-plan-view";
import { mount, useWidget } from "./shared";

function Screen() {
  const state = useWidget<PlanData>("MyPlan");
  return <MyPlan {...state} />;
}

mount(<Screen />);