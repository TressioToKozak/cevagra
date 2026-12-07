module.exports = async function chooseDepartment(page, department) {
  await page.getByRole('combobox', {name: 'Department'}).click();
  await page.getByRole('option', {name: department, exact: true}).click();
};
